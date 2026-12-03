import { chmodSync, existsSync, lstatSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { TextDecoder } from "node:util"
import { T } from "../runtime/i18n.mjs"
import { RULES } from "../rules.mjs"
import { AGENT_HOOK_ADAPTERS, RULE_ADAPTERS } from "./harness-surfaces.mjs"
import {
  collectCommands,
  harness,
  loadRegistry,
  mergeHooks,
  renderPath,
  scanJsonc,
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

function readUtf8Strict(path) {
  const bytes = readFileSync(path)
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) } catch { return null }
}

// Call only after JSON.parse has validated syntax; compare decoded keys per object.
export function hasDuplicateJsonKeys(text) {
  const tokens = scanJsonc(text).filter((token) => token.type !== "ws")
  const stack = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token.type === "punct") {
      const c = text[token.start]
      if (c === "{") stack.push(new Set())
      else if (c === "[") stack.push(null)
      else if (c === "}" || c === "]") stack.pop()
    } else if (token.type === "string" && tokens[i + 1]?.type === "punct" && text[tokens[i + 1].start] === ":") {
      const keys = stack[stack.length - 1]
      const key = JSON.parse(text.slice(token.start, token.end))
      if (keys.has(key)) return true
      keys.add(key)
    }
  }
  return false
}

function isCanonicalCopilotConfig(text, copilot) {
  let config
  try { config = JSON.parse(text); if (hasDuplicateJsonKeys(text)) return false } catch { return false }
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
  return AGENT_HOOK_ADAPTERS.map(({ id, modes }) => ({ id, path: hookTarget(id), shape: hooksOf(id).shape, modes }))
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

function assertRegularOrAbsent(path) {
  try {
    const info = lstatSync(path)
    if (!info.isFile() || info.nlink !== 1) throw new Error(`target must be a regular single-link file: ${path}`)
  } catch (error) {
    if (error?.code !== "ENOENT") throw error
  }
}

function ambiguousMarkers(text, open, close) {
  const lines = text.split(/\r?\n/)
  const openings = lines.filter((line) => line.includes(open))
  const closings = lines.filter((line) => line.includes(close))
  if (openings.length === 0 && closings.length === 0) return false
  if (openings.length !== 1 || closings.length !== 1) return true
  if (openings[0] !== open || closings[0] !== close) return true
  return lines.indexOf(open) >= lines.indexOf(close)
}

function shellPathIsSafe(path) {
  return !/["`$\\\r\n]/.test(path) && (process.platform !== "win32" || !/[%!]/.test(path))
}

function ownedNpmScript(command, key) {
  if (typeof command !== "string") return false
  const match = /^node\s+"([^"\r\n]+)"\s+(--staged(?:\s+--strict)?|scan)\s*$/.exec(command)
  if (!match || !shellPathIsSafe(match[1])) return false
  const path = match[1].replaceAll("\\", "/")
  if (path !== scannerPath() && !/(?:^|\/)stop-ai-slop\/(?:skill\/)?scripts\/scan\.mjs$/.test(path)) return false
  return key === "stop-ai-slop" ? match[2].startsWith("--staged") : match[2] === "scan"
}

function hasModifiedHookEntry(existing, id, isMine, matcher) {
  const container = id === "devin" ? existing : existing?.hooks
  if (!container || typeof container !== "object" || Array.isArray(container)) return false
  const modes = id === "claude" ? { Stop: "--stop-check", UserPromptSubmit: "--prompt-guard" } : { PreToolUse: "--pre-tool" }
  for (const [event, entries] of Object.entries(container)) {
    if (!Array.isArray(entries)) continue
    for (const group of entries) {
      if (!group || typeof group !== "object" || Array.isArray(group)) continue
      if (typeof group.command === "string" && isMine(group.command)) return true
      if (!Array.isArray(group.hooks)) continue
      const owned = group.hooks.filter((leaf) => typeof leaf?.command === "string" && isMine(leaf.command))
      if (owned.length === 0) continue
      if (!modes[event] || Object.keys(group).some((key) => key !== "hooks" && !(id === "codex" && key === "matcher"))) return true
      if (id === "codex" && group.matcher !== matcher) return true
      for (const leaf of owned) {
        if (leaf.type !== "command" || Object.keys(leaf).some((key) => key !== "type" && key !== "command") || !agentHookPath(leaf.command, [modes[event]])) return true
      }
    }
  }
  return false
}

export function hooksDirFor(root) {
  return resolveHooksDir(root)
}

export function cmdInstall(strict = false) {
  const root = process.cwd()
  const abs = scannerPath()
  const stagedCmd = `node "${abs}" --staged${strict ? " --strict" : ""}`
  const allCmd = `node "${abs}" scan`
  const MARK = `# >>> ${SLOP_GATE_ID} >>>`
  const CLOSE = `# <<< ${SLOP_GATE_ID} <<<`
  const precommitBlock = (strictMode) => `${MARK}\nif [ ! -f "${abs}" ]; then\n  echo "slop-gate: сканер не найден: ${abs} — запустите --install заново" >&2\n  exit 2\nfi\nnode "${abs}" --staged${strictMode ? " --strict" : ""}\n${CLOSE}\n`
  const block = precommitBlock(strict)
  const pkgPath = join(root, "package.json")
  const hooksDir = hooksDirFor(root)
  if (!shellPathIsSafe(abs)) {
    console.error("slop-gate: scanner path cannot be quoted safely")
    return 2
  }
  try {
    assertNoSymlinkComponents(pkgPath)
    assertRegularOrAbsent(pkgPath)
    if (hooksDir !== null) {
      const hook = join(hooksDir, "pre-commit")
      assertNoSymlinkComponents(hook)
      assertRegularOrAbsent(hook)
      if (existsSync(hook)) {
        const text = readFileSync(hook, "utf8")
        if (ambiguousMarkers(text, MARK, CLOSE)) throw new Error("pre-commit contains ambiguous stop-ai-slop markers; review it manually")
        if (text.includes(MARK)) {
          const start = text.indexOf(MARK)
          const end = text.indexOf(CLOSE, start) + CLOSE.length
          const current = text.slice(start, end)
          if (![precommitBlock(false).trimEnd(), precommitBlock(true).trimEnd()].includes(current)) {
            throw new Error("pre-commit contains a modified or older stop-ai-slop block; review and migrate it manually")
          }
        }
      }
    }
  } catch (error) {
    console.error(`slop-gate: не удалось безопасно установить гейт: ${error instanceof Error ? error.message : String(error)}`)
    return 2
  }
  if (existsSync(pkgPath)) {
    const raw = readUtf8Strict(pkgPath)
    if (raw === null) {
      console.error("slop-gate: package.json is not valid UTF-8; file left untouched")
      return 2
    }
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
      if (hasDuplicateJsonKeys(noBom)) {
        console.error("slop-gate: package.json contains duplicate keys; file left untouched")
        return 2
      }
    }
    if (typeof pkg !== "object" || pkg === null || Array.isArray(pkg)) {
      console.error(T("pkgNotJson", pkgPath))
      return 2
    }
    if (pkg.scripts === undefined) pkg.scripts = {}
    else if (typeof pkg.scripts !== "object" || pkg.scripts === null || Array.isArray(pkg.scripts)) {
      console.error("slop-gate: package.json scripts must be an object; file left untouched")
      return 2
    }
    const before = JSON.stringify(pkg.scripts)
    const had = Object.prototype.hasOwnProperty.call(pkg.scripts, "stop-ai-slop")
    let skipped = false
    for (const [key, value] of [["stop-ai-slop", stagedCmd], ["stop-ai-slop:all", allCmd]]) {
      if (!Object.prototype.hasOwnProperty.call(pkg.scripts, key) || ownedNpmScript(pkg.scripts[key], key)) pkg.scripts[key] = value
      else {
        skipped = true
        console.log(`slop-gate: package.json — scripts.${key} пропущен (чужая или изменённая команда)`)
      }
    }
    if (JSON.stringify(pkg.scripts) === before) console.log(skipped ? "slop-gate: package.json — scripts не изменены" : "slop-gate: package.json — scripts уже на месте")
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
  if (hooksDir === null) {
    console.log("slop-gate: .git не найден — pre-commit hook пропущен")
    return 0
  }
  const hookPath = join(hooksDir, "pre-commit")
  let result
  try {
    const previousUmask = process.platform === "win32" ? null : process.umask()
    if (previousUmask !== null) process.umask(previousUmask | 0o077)
    try {
      result = writeMarkerBlock(hookPath, block, { variant: "shell-block", id: SLOP_GATE_ID, executable: false })
    } finally {
      if (previousUmask !== null) process.umask(previousUmask)
    }
    if (process.platform !== "win32") {
      const info = lstatSync(hookPath)
      if (!info.isFile() || info.nlink !== 1) throw new Error("pre-commit must be a regular single-link file")
      const mode = info.mode & 0o7777
      if ((mode & 0o100) === 0) chmodSync(hookPath, mode | 0o100)
    }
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
  const targets = AGENT_HOOK_ADAPTERS.filter(({ optional }) => !optional || epistemic).map(({ id }) => hookTarget(id))
  try {
    for (const target of targets) {
      const path = join(root, target)
      assertNoSymlinkComponents(path)
      assertRegularOrAbsent(path)
    }
  } catch (error) {
    console.error(`slop-gate: не удалось безопасно установить хуки: ${error instanceof Error ? error.message : String(error)}`)
    return 2
  }
  const abs = scannerPath()
  const useNative = process.env.STOP_AI_SLOP_EXPERIMENTAL_NATIVE === "1" && process.platform !== "win32"
  const launcher = abs.replace(/scan\.mjs$/, "pre-tool-native.sh")
  if (!shellPathIsSafe(useNative ? launcher : abs)) {
    console.error("slop-gate: hook path cannot be quoted safely")
    return 2
  }
  const command = useNative ? `sh "${launcher}"` : `node "${abs}" --pre-tool`
  const stopCmd = useNative ? `sh "${launcher}" --stop-check` : `node "${abs}" --stop-check`
  const promptCmd = useNative ? `sh "${launcher}" --prompt-guard` : `node "${abs}" --prompt-guard`
  const matcher = "Write|Edit|MultiEdit|write_file|replace|apply_patch"
  const modes = [...new Set(AGENT_HOOK_ADAPTERS.filter(({ optional }) => !optional || epistemic).flatMap(({ modes: supported }) => supported))]
  const isMine = (cmd) => agentHookPath(cmd, modes) !== null
  const mergeHook = (id, rel, template, shape) => {
    const file = join(root, rel)
    let existing = null
    if (existsSync(file)) {
      const raw = readUtf8Strict(file)
      if (raw === null) {
        console.log(`slop-gate: ${rel} — не UTF-8, пропущен`)
        return
      }
      const text = raw.replace(/^\uFEFF/, "")
      try { existing = JSON.parse(text) } catch {
        console.log(`slop-gate: ${rel} — не JSON, пропущен`)
        return
      }
      if (existing === null || typeof existing !== "object" || Array.isArray(existing)) {
        console.log(`slop-gate: ${rel} — не объект, пропущен`)
        return
      }
      if (hasDuplicateJsonKeys(text)) {
        console.log(`slop-gate: ${rel} — повторяющиеся ключи JSON, пропущен`)
        return
      }
    }
    if (existing !== null && hasModifiedHookEntry(existing, id, isMine, matcher)) {
      console.log(`slop-gate: ${rel} — пропущен (изменённая запись хука; требуется ручная миграция)`)
      return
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
    "codex", hookTarget("codex"),
    { hooks: { PreToolUse: [{ matcher, hooks: [{ type: "command", command }] }] } },
    hooksOf("codex").shape,
  )
  mergeHook(
    "devin", hookTarget("devin"),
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
  const copilotExists = existsSync(vscodeFile)
  const prev = copilotExists ? readUtf8Strict(vscodeFile) : null
  if (copilotExists && prev === null) {
    console.log(`slop-gate: ${vscodeRel} — пропущен (не UTF-8)`)
  } else if (prev !== null && prev !== vscodeData && !isCanonicalCopilotConfig(prev, copilot)) {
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
      "claude", hookTarget("claude"),
      {
        hooks: {
          Stop: [{ hooks: [{ type: "command", command: stopCmd }] }],
          UserPromptSubmit: [{ hooks: [{ type: "command", command: promptCmd }] }],
        },
      },
      hooksOf("claude").shape,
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
  try {
    for (const id of RULE_ADAPTERS) {
      const target = join(root, ruleTarget(id))
      assertNoSymlinkComponents(target)
      assertRegularOrAbsent(target)
    }
  } catch (error) {
    console.error(`slop-gate: не удалось безопасно установить правила: ${error instanceof Error ? error.message : String(error)}`)
    return 2
  }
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
  const writeUnchangedOrCreate = (rel, content, create) => {
    const file = join(root, rel)
    const prev = existsSync(file) ? readFileSync(file, "utf8") : null
    if (prev !== null) {
      console.log(message(rel, prev === content ? "unchanged" : "skipped-foreign"))
      return
    }
    create()
  }
  const cursor = ruleTarget("cursor")
  const fields = [
    ["description", "stop-ai-slop — политика комментариев: одна строка, только WHY"],
    ["globs", '"**/*"'],
    ["alwaysApply", "true"],
  ]
  const cursorContent = `---\n${fields.map(([key, value]) => `${key}: ${value}\n`).join("")}---\n\n${body}`
  writeUnchangedOrCreate(cursor, cursorContent, () => writeMarked(cursor, null, { variant: "mdc-frontmatter", fields, body }))
  for (const [id, marker] of [["windsurf", hashMarker], ["aider", generatedMarker], ["cline", hashMarker]]) {
    const rel = ruleTarget(id)
    const content = `${marker}\n${id === "aider" ? "\n" : ""}${body}`
    writeUnchangedOrCreate(rel, content, () => writeMarked(rel, content, { variant: "first-line-marker", marker }))
  }
  const devin = ruleTarget("devin")
  const devinContent = `${generatedMarker}\n\n${body}`
  writeUnchangedOrCreate(devin, devinContent, () => writeMarked(devin, devinContent, { variant: "first-line-marker", marker: generatedMarker }))
  const copilot = ruleTarget("copilot")
  const copilotPath = join(root, copilot)
  const copilotBlock = `${blockOpen}\n# stop-ai-slop\n\n${body}${blockClose}\n`
  const previous = existsSync(copilotPath) ? readFileSync(copilotPath, "utf8") : null
  if (previous !== null && ambiguousMarkers(previous, blockOpen, blockClose)) {
    console.log(`slop-gate: ${copilot} — пропущен (неоднозначные маркеры)`)
  } else if (previous !== null && previous.includes(blockOpen)) {
    const start = previous.indexOf(blockOpen)
    const end = previous.indexOf(blockClose, start) + blockClose.length
    console.log(message(copilot, previous.slice(start, end) === copilotBlock.trimEnd() ? "unchanged" : "skipped-foreign"))
  } else {
    writeMarked(copilot, copilotBlock, { variant: "html-block", id: "stop-ai-slop" })
  }
  return 0
}
