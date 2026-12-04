import { existsSync, lstatSync, mkdirSync, readFileSync } from "node:fs"
import { dirname, join, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { TextDecoder } from "node:util"
import { T } from "../runtime/i18n.mjs"
import { RULES } from "../rules.mjs"
import { AGENT_HOOK_ADAPTERS, RULE_ADAPTERS } from "./harness-surfaces.mjs"
import { readPackageFile, replacePackageFile } from "./package-file.mjs"
import { preparePrecommit, installPrecommit } from "./precommit-file.mjs"
import { MAX_INSTALL_BYTES, readStableFile, writeStableFile } from "./stable-file.mjs"
import {
  collectCommands,
  harness,
  loadRegistry,
  renderPath,
  scanJsonc,
  resolveHooksDir,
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

function appendHookGroups(existing, template, rootScoped) {
  const merged = { ...existing }
  const current = rootScoped ? existing : existing.hooks ?? {}
  const incoming = rootScoped ? template : template.hooks
  if (!current || typeof current !== "object" || Array.isArray(current)) throw new Error("hook event map is not an object")
  const events = { ...current }
  for (const [event, groups] of Object.entries(incoming)) {
    if (Object.prototype.hasOwnProperty.call(events, event) && !Array.isArray(events[event])) throw new Error("hook event is not an array")
    events[event] = [...(events[event] ?? []), ...groups]
  }
  if (rootScoped) return events
  merged.hooks = events
  return merged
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
  let hookPlan
  try {
    assertNoSymlinkComponents(pkgPath)
    assertRegularOrAbsent(pkgPath)
    if (hooksDir !== null) {
      const hook = join(hooksDir, "pre-commit")
      assertNoSymlinkComponents(hook)
      assertRegularOrAbsent(hook)
      hookPlan = preparePrecommit(hook, block, [precommitBlock(false).trimEnd(), precommitBlock(true).trimEnd()], MARK, CLOSE)
    }
  } catch (error) {
    console.error(`slop-gate: не удалось безопасно установить гейт: ${error instanceof Error ? error.message : String(error)}`)
    return 2
  }
  if (existsSync(pkgPath)) {
    let snapshot, raw
    try { snapshot = readPackageFile(pkgPath) } catch (error) {
      console.error(`slop-gate: не удалось прочитать package.json: ${error.message}`)
      return 2
    }
    try { raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(snapshot.bytes) } catch { raw = null }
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
    const desired = [["stop-ai-slop", stagedCmd], ["stop-ai-slop:all", allCmd]]
    const conflicts = desired.filter(([key, value]) => Object.prototype.hasOwnProperty.call(pkg.scripts, key) && pkg.scripts[key] !== value)
    if (conflicts.length > 0) {
      console.error(`slop-gate: package.json — конфликт scripts: ${conflicts.map(([key]) => key).join(", ")}; проверьте и измените вручную, установка отменена`)
      return 2
    }
    for (const [key, value] of desired) if (!Object.prototype.hasOwnProperty.call(pkg.scripts, key)) pkg.scripts[key] = value
    if (JSON.stringify(pkg.scripts) === before) console.log("slop-gate: package.json — scripts уже на месте")
    else {
      const eol = raw.includes("\r\n") ? "\r\n" : "\n"
      const indent = raw.match(/^[ \t]+(?=")/m)?.[0] ?? null
      const body = indent === null ? JSON.stringify(pkg) : JSON.stringify(pkg, null, indent)
      const bom = raw.charCodeAt(0) === 0xfeff ? String.fromCharCode(0xfeff) : ""
      const updated = bom + (eol === "\r\n" ? body.replace(/\n/g, "\r\n") : body) + (/\r?\n$/.test(raw) ? eol : "")
      try { replacePackageFile(pkgPath, snapshot, updated) } catch (error) {
        console.error(`slop-gate: не удалось записать package.json: ${error.message}`)
        return 2
      }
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
  let action
  try {
    action = installPrecommit(hookPath, hookPlan)
  } catch (error) {
    console.error(`slop-gate: не удалось записать pre-commit hook в ${hookPath}: ${error.message}`)
    return 2
  }
  if (action === "created") console.log("slop-gate: pre-commit hook создан")
  else if (action === "appended") console.log("slop-gate: pre-commit hook — добавлен блок после существующего содержимого")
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
  const isRecognized = (cmd) => agentHookPath(cmd) !== null
  const plans = []
  const readHook = (file, rel) => {
    let snapshot
    try { snapshot = readStableFile(file, rel) } catch (error) {
      if (error?.code === "ENOENT") return { snapshot: null, raw: null }
      throw error
    }
    try { return { snapshot, raw: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(snapshot.bytes) } }
    catch { return { snapshot, raw: null } }
  }
  const queueWrite = (rel, snapshot, text, message) => {
    if (Buffer.byteLength(text, "utf8") > MAX_INSTALL_BYTES) throw new Error(`updated ${rel} exceeds 4 MiB`)
    if (snapshot && (snapshot.info.mode & 0o222n) === 0n) throw new Error(`${rel} is read-only`)
    const mode = snapshot ? Number(snapshot.info.mode & 0o7777n) : 0o666 & ~process.umask()
    plans.push({ rel, snapshot, text, mode, message })
  }
  const mergeHook = (id, rel, template, shape) => {
    const { snapshot, raw } = readHook(join(root, rel), rel)
    let existing = null
    if (snapshot) {
      if (raw === null) { plans.push({ rel, message: "не UTF-8, пропущен" }); return }
      const text = raw.replace(/^\uFEFF/, "")
      try { existing = JSON.parse(text) } catch { plans.push({ rel, message: "не JSON, пропущен" }); return }
      if (existing === null || typeof existing !== "object" || Array.isArray(existing)) { plans.push({ rel, message: "не объект, пропущен" }); return }
      if (hasDuplicateJsonKeys(text)) { plans.push({ rel, message: "повторяющиеся ключи JSON, пропущен" }); return }
    }
    if (existing !== null && collectCommands(existing, { shape }).some(isRecognized)) {
      plans.push({ rel, message: "пропущен (неподтверждённое владение хуком; требуется ручная проверка)" }); return
    }
    let merged
    try { merged = appendHookGroups(existing ?? {}, template, id === "devin") } catch {
      plans.push({ rel, message: "несовместимая структура хуков, пропущен" }); return
    }
    queueWrite(rel, snapshot, JSON.stringify(merged, null, 2) + "\n", "хук добавлен")
  }
  try {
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
    const { snapshot, raw } = readHook(join(root, vscodeRel), vscodeRel)
    if (snapshot && raw === null) plans.push({ rel: vscodeRel, message: "пропущен (не UTF-8)" })
    else if (snapshot && raw !== vscodeData) plans.push({ rel: vscodeRel, message: "пропущен (чужой или изменённый конфиг)" })
    else if (snapshot) plans.push({ rel: vscodeRel, message: "уже на месте" })
    else queueWrite(vscodeRel, null, vscodeData, "создан")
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
    for (const plan of plans) {
      if (plan.text !== undefined) {
        const file = join(root, plan.rel)
        assertNoSymlinkComponents(file)
        mkdirSync(dirname(file), { recursive: true })
        writeStableFile(file, plan.snapshot, plan.text, plan.rel, plan.mode)
      }
      console.log(`slop-gate: ${plan.rel} — ${plan.message}`)
    }
  } catch (error) {
    console.error(`slop-gate: не удалось безопасно установить хуки: ${error instanceof Error ? error.message : String(error)}`)
    return 2
  }
  console.log(`slop-gate: добавьте в ${hookTarget("gemini")}:`)
  console.log(`"hooks": ${JSON.stringify({ BeforeTool: [{ matcher: "write_file|replace", hooks: [{ type: "command", command: "npx stop-ai-slop --pre-tool", timeout: 60000 }] }] }, null, 2)}`)
  console.log(`slop-gate: добавьте в ${hookTarget("qwen")}:`)
  console.log(`"hooks": ${JSON.stringify({ PreToolUse: [{ matcher: "write_file|replace", hooks: [{ type: "command", command: "npx stop-ai-slop --pre-tool" }] }] }, null, 2)}`)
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
