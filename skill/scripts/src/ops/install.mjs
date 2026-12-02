import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { T } from "../runtime/i18n.mjs"
import { RULES } from "../rules.mjs"
import {
  ConfigParseError,
  collectCommands,
  harness,
  loadRegistry,
  mergeHooks,
  readJsonConfig,
  renderPath,
  resolveHooksDir,
  writeJsonAtomic,
  writeMarkerBlock,
} from "../../vendor/harness-kit/src/index.mjs"
import { assertNoSymlinkComponents } from "../../vendor/harness-kit/src/atomic.mjs"

export const SLOP_GATE_ID = "slop-gate"

export function scannerPath() {
  return join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scan.mjs").split(sep).join("/")
}

export function agentHookPath(command, modes = ["--pre-tool", "--stop-check", "--prompt-guard"]) {
  if (typeof command !== "string") return null
  const launcher = /^sh\s+"([^"\r\n]+\/pre-tool-native\.sh)"(?:\s+(--prompt-guard|--stop-check))?\s*$/.exec(command)
  if (launcher && modes.includes(launcher[2] ?? "--pre-tool")) {
    const path = launcher[1].replaceAll("\\", "/")
    const scanner = path.replace(/pre-tool-native\.sh$/, "scan.mjs")
    if (scanner === scannerPath() || /(?:^|\/)stop-ai-slop\/(?:skill\/)?scripts\/scan\.mjs$/.test(scanner)) return path
  }
  const match = /^node\s+"([^"\r\n]+)"\s+(--pre-tool|--stop-check|--prompt-guard)\s*$/.exec(command)
  if (!match || !modes.includes(match[2])) return null
  const path = match[1].replaceAll("\\", "/")
  if (path === scannerPath() || /(?:^|\/)stop-ai-slop\/(?:skill\/)?scripts\/scan\.mjs$/.test(path)) return path
  return null
}

function isCanonicalCopilotConfig(text, copilot) {
  let config
  try { config = JSON.parse(text) } catch { return false }
  if (!config || Array.isArray(config) || typeof config !== "object") return false
  if (Object.keys(config).some((key) => key !== "version" && key !== "hooks") || config.version !== 1) return false
  if (!config.hooks || typeof config.hooks !== "object" || Array.isArray(config.hooks)) return false
  const event = copilot.events.find((item) => item.startsWith("pre")) ?? "preToolUse"
  if (Object.keys(config.hooks).length !== 1 || !Array.isArray(config.hooks[event]) || config.hooks[event].length !== 1) return false
  const hook = config.hooks[event][0]
  if (!hook || typeof hook !== "object" || Array.isArray(hook)) return false
  const timeout = copilot.entryFields.timeoutUnit
  if (Object.keys(hook).length !== 3 || !Object.keys(hook).every((key) => ["type", "command", timeout].includes(key))) return false
  return hook.type === (copilot.entryFields.type ?? "command") && hook[timeout] === 30 && agentHookPath(hook.command, ["--pre-tool"]) !== null
}

export function agentHookSurfaces() {
  return ["codex", "devin", "copilot"].map((id) => ({ id, path: hookTarget(id), shape: hooksOf(id).shape, modes: ["--pre-tool"] }))
    .concat([{ id: "claude", path: hookTarget("claude"), shape: hooksOf("claude").shape, modes: ["--stop-check", "--prompt-guard"] }])
}

const REGISTRY = loadRegistry()
const TOOL = "stop-ai-slop"
const hooksOf = (id) => {
  const hooks = harness(REGISTRY, id).hooks
  if (hooks === null || hooks === undefined) throw new Error(`stop-ai-slop: harness "${id}" has no hooks config`)
  return hooks
}
const hookTarget = (id) => renderPath(hooksOf(id).config.project, { tool: TOOL })
const ruleTarget = (id) => {
  const rules = harness(REGISTRY, id).rules
  if (!Array.isArray(rules) || rules.length === 0) throw new Error(`stop-ai-slop: harness "${id}" has no rules path`)
  return renderPath(rules[0].path, { id: TOOL, tool: TOOL })
}

export function hooksDirFor(root) {
  return resolveHooksDir(root)
}

export function cmdInstall(strict = false) {
  const root = process.cwd()
  const abs = scannerPath()
  const stagedCmd = `node "${abs}" --staged${strict ? " --strict" : ""}`
  const allCmd = `node "${abs}" scan`
  const pkgPath = join(root, "package.json")
  if (existsSync(pkgPath)) {
    const raw = readFileSync(pkgPath, "utf8")
    const noBom = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
    let pkg
    if (noBom.trim() === "") {
      pkg = {}
    } else {
      try {
        pkg = JSON.parse(noBom)
      } catch {
        console.error(T("pkgNotJson", pkgPath))
        return 2
      }
    }
    if (typeof pkg !== "object" || pkg === null || Array.isArray(pkg)) {
      console.error(T("pkgNotJson", pkgPath))
      return 2
    }
    pkg.scripts = typeof pkg.scripts === "object" && pkg.scripts !== null ? pkg.scripts : {}
    const before = JSON.stringify(pkg.scripts)
    const had = Object.prototype.hasOwnProperty.call(pkg.scripts, "stop-ai-slop")
    pkg.scripts["stop-ai-slop"] = stagedCmd
    pkg.scripts["stop-ai-slop:all"] = allCmd
    if (JSON.stringify(pkg.scripts) === before) console.log("slop-gate: package.json — scripts уже на месте")
    else {
      const eol = raw.includes("\r\n") ? "\r\n" : "\n"
      const indent = raw.match(/^[ \t]+(?=")/m)?.[0] ?? null
      const body = indent === null ? JSON.stringify(pkg) : JSON.stringify(pkg, null, indent)
      const bom = raw.charCodeAt(0) === 0xfeff ? String.fromCharCode(0xfeff) : ""
      writeFileSync(pkgPath, bom + (eol === "\r\n" ? body.replace(/\n/g, "\r\n") : body) + (/\r?\n$/.test(raw) ? eol : ""))
      console.log(`slop-gate: package.json — ${had ? "обновлены" : "добавлены"} scripts.stop-ai-slop и scripts.stop-ai-slop:all`)
    }
  } else {
    console.log("slop-gate: package.json не найден — npm scripts пропущены")
  }
  const hooksDir = hooksDirFor(root)
  if (hooksDir === null) {
    console.log("slop-gate: .git не найден — pre-commit hook пропущен")
    return 0
  }
  const hookPath = join(hooksDir, "pre-commit")
  const MARK = `# >>> ${SLOP_GATE_ID} >>>`
  const block = `${MARK}\nif [ ! -f "${abs}" ]; then\n  echo "slop-gate: сканер не найден: ${abs} — запустите --install заново" >&2\n  exit 2\nfi\n${stagedCmd}\n# <<< ${SLOP_GATE_ID} <<<\n`
  let result
  try {
    result = writeMarkerBlock(hookPath, block, { variant: "shell-block", id: SLOP_GATE_ID })
  } catch (error) {
    console.error(`slop-gate: не удалось записать pre-commit hook в ${hookPath}: ${error.message}`)
    return 2
  }
  if (result.action === "created") console.log("slop-gate: pre-commit hook создан")
  else if (result.action === "appended") console.log("slop-gate: pre-commit hook — добавлен блок после существующего содержимого")
  else console.log(`slop-gate: pre-commit hook — ${SLOP_GATE_ID} блок обновлён`)
  return 0
}

export function cmdInstallHooks(epistemic = false) {
  const root = process.cwd()
  const targets = ["codex", "devin", "copilot", ...(epistemic ? ["claude"] : [])].map(hookTarget)
  try {
    for (const target of targets) assertNoSymlinkComponents(join(root, target))
  } catch (error) {
    console.error(`slop-gate: не удалось безопасно установить хуки: ${error instanceof Error ? error.message : String(error)}`)
    return 2
  }
  const abs = scannerPath()
  const useNative = process.env.STOP_AI_SLOP_EXPERIMENTAL_NATIVE === "1" && process.platform !== "win32"
  const launcher = abs.replace(/scan\.mjs$/, "pre-tool-native.sh")
  // A double-quoted shell path must not perform expansion or command substitution.
  if (useNative && /["`$\\\r\n]/.test(launcher)) {
    console.error("slop-gate: native launcher path cannot be quoted safely")
    return 2
  }
  const command = useNative ? `sh "${launcher}"` : `node "${abs}" --pre-tool`
  const stopCmd = useNative ? `sh "${launcher}" --stop-check` : `node "${abs}" --stop-check`
  const promptCmd = useNative ? `sh "${launcher}" --prompt-guard` : `node "${abs}" --prompt-guard`
  const matcher = "Write|Edit|MultiEdit|write_file|replace|apply_patch"
  const modes = epistemic ? ["--pre-tool", "--stop-check", "--prompt-guard"] : ["--pre-tool"]
  const isMine = (cmd) => agentHookPath(cmd, modes) !== null
  const mergeHook = (rel, template, shape) => {
    const file = join(root, rel)
    let existing
    try {
      existing = readJsonConfig(file)
    } catch (error) {
      if (error instanceof ConfigParseError) {
        console.log(`slop-gate: ${rel} — ${error.message.includes("not valid JSON") ? "не JSON" : "не объект"}, пропущен`)
        return
      }
      throw error
    }
    let merged
    try {
      merged = mergeHooks(existing ?? {}, template, { shape, isMine })
    } catch {
      console.log(`slop-gate: ${rel} — не объект, пропущен`)
      return
    }
    const hadOwn = existing !== null && collectCommands(existing, { shape }).some(isMine)
    writeJsonAtomic(file, merged, { backup: false })
    console.log(`slop-gate: ${rel} — ${hadOwn ? "хук обновлён" : "хук добавлен"}`)
  }
  mergeHook(
    hookTarget("codex"),
    { hooks: { PreToolUse: [{ matcher, hooks: [{ type: "command", command }] }] } },
    hooksOf("codex").shape,
  )
  mergeHook(
    hookTarget("devin"),
    { PreToolUse: [{ hooks: [{ type: "command", command }] }] },
    hooksOf("devin").shape,
  )
  const vscodeRel = hookTarget("copilot")
  const vscodeFile = join(root, vscodeRel)
  const copilot = hooksOf("copilot")
  const vscodeObj = {
    ...(copilot.envelope ?? {}),
    hooks: {
      [copilot.events.find((event) => event.startsWith("pre")) ?? "preToolUse"]: [
        { type: copilot.entryFields.type ?? "command", command, [copilot.entryFields.timeoutUnit]: 30 },
      ],
    },
  }
  const vscodeData = JSON.stringify(vscodeObj, null, 2) + "\n"
  const prev = existsSync(vscodeFile) ? readFileSync(vscodeFile, "utf8") : null
  if (prev !== null && prev !== vscodeData && !isCanonicalCopilotConfig(prev, copilot)) {
    console.log(`slop-gate: ${vscodeRel} — пропущен (чужой или изменённый конфиг)`)
  } else {
    if (prev !== vscodeData) writeJsonAtomic(vscodeFile, vscodeObj, { backup: false })
    console.log(`slop-gate: ${vscodeRel} — ${prev === null ? "создан" : prev === vscodeData ? "уже на месте" : "обновлён"}`)
  }
  console.log(`slop-gate: добавьте в ${hookTarget("gemini")}:`)
  console.log(`"hooks": ${JSON.stringify({ BeforeTool: [{ matcher: "write_file|replace", hooks: [{ type: "command", command: "npx stop-ai-slop --pre-tool", timeout: 60000 }] }] }, null, 2)}`)
  console.log(`slop-gate: добавьте в ${hookTarget("qwen")}:`)
  console.log(`"hooks": ${JSON.stringify({ PreToolUse: [{ matcher: "write_file|replace", hooks: [{ type: "command", command: "npx stop-ai-slop --pre-tool" }] }] }, null, 2)}`)
  if (epistemic) {
    mergeHook(
      hookTarget("claude"),
      {
        hooks: {
          Stop: [{ hooks: [{ type: "command", command: stopCmd }] }],
          UserPromptSubmit: [{ hooks: [{ type: "command", command: promptCmd }] }],
        },
      },
      hooksOf("codex").shape,
    )
  }
  return 0
}

export function generateRulesContent() {
  const lines = [
    "# stop-ai-slop — политика комментариев",
    "",
    "Комментарий — максимум одна строка и только неочевидное внешнее ограничение, инвариант или воркэраунд. Пересказ диффа живёт в коммите, WHY теста — в его имени.",
    "",
    "## Правила",
    "",
  ]
  for (const rule of RULES) {
    lines.push(`- \`${rule.id}\` (${rule.severity}): ${rule.message}${rule.instead ? ` Вместо: ${rule.instead}` : ""}`)
  }
  lines.push(
    "",
    "## Анти-обход",
    "",
    "Не обходите гейт косметическим перефразированием, пропусками тестов (.skip/#[ignore]), пустыми catch {} или ослаблением конфига; при конфликте остановитесь и спросите пользователя.",
    "",
    "## Проверка",
    "",
    "npx stop-ai-slop scan . — полный скан; npx stop-ai-slop --staged — staged-строки; npx stop-ai-slop --harness --format agent — все слои (comments + integrity + arch + drift).",
  )
  return lines.join("\n") + "\n"
}

export function cmdInstallRules() {
  const root = process.cwd()
  const body = generateRulesContent()
  const hashMarker = "# stop-ai-slop generated rules"
  const generatedMarker = "Generated by stop-ai-slop"
  const blockOpen = "<!-- >>> stop-ai-slop >>> -->"
  const blockClose = "<!-- <<< stop-ai-slop <<< -->"
  const message = (rel, action) => {
    if (action === "skipped-foreign") return `slop-gate: ${rel} — пропущен (чужой контент)`
    if (action === "unchanged") return `slop-gate: ${rel} — уже на месте`
    return `slop-gate: ${rel} — ${action === "created" ? "создан" : "обновлён"}`
  }
  const writeMarked = (rel, block, opts) => {
    const result = writeMarkerBlock(join(root, rel), block, opts)
    console.log(message(rel, result.action))
  }
  const writeOwned = (rel, content) => {
    const file = join(root, rel)
    const prev = existsSync(file) ? readFileSync(file, "utf8") : null
    if (prev === content) {
      console.log(`slop-gate: ${rel} — уже на месте`)
      return
    }
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, content)
    console.log(`slop-gate: ${rel} — ${prev === null ? "создан" : "обновлён"}`)
  }
  writeMarked(ruleTarget("cursor"), null, {
    variant: "mdc-frontmatter",
    fields: [
      ["description", "stop-ai-slop — политика комментариев: одна строка, только WHY"],
      ["globs", '"**/*"'],
      ["alwaysApply", "true"],
    ],
    body,
  })
  writeMarked(ruleTarget("windsurf"), `${hashMarker}\n${body}`, { variant: "first-line-marker", marker: hashMarker })
  writeMarked(ruleTarget("aider"), `${generatedMarker}\n\n${body}`, { variant: "first-line-marker", marker: generatedMarker })
  writeMarked(ruleTarget("cline"), `${hashMarker}\n${body}`, { variant: "first-line-marker", marker: hashMarker })
  writeOwned(ruleTarget("devin"), `${generatedMarker}\n\n${body}`)
  writeMarked(ruleTarget("copilot"), `${blockOpen}\n# stop-ai-slop\n\n${body}${blockClose}\n`, {
    variant: "html-block",
    id: "stop-ai-slop",
  })
  return 0
}
