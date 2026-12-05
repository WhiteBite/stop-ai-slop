import { execFileSync } from "node:child_process"
import { existsSync, lstatSync } from "node:fs"
import { dirname, join, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { TextDecoder } from "node:util"
import { T } from "../runtime/i18n.mjs"
import { GIT_OPTIONS } from "../runtime/git.mjs"
import { parseUnambiguousJson } from "../gate/json.mjs"
import { RULES } from "../rules.mjs"
import { AGENT_HOOK_ADAPTERS, PRINTED_HOOK_SPECS, RULE_ADAPTER_SPECS, validateHarnessSurfaces } from "./harness-surfaces.mjs"
import { readPackageFile, replacePackageFile } from "./file-state/package-file.mjs"
import { preparePrecommit, installPrecommit } from "./file-state/precommit-file.mjs"
import { applyInstallPlans, planInstallWrite, readInstallText } from "./file-state/install-files.mjs"
import {
  collectCommands,
  harness,
  loadRegistry,
  renderPath,
  resolveHooksDir,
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

// Refuse JSON that cannot survive the installer's parse/stringify round trip safely.
export function parseInstallerJson(text) {
  const value = parseUnambiguousJson(text)
  const pending = [value]
  while (pending.length) {
    const item = pending.pop()
    if (typeof item === "number" && Number.isInteger(item) && !Number.isSafeInteger(item)) throw new Error("unsafe JSON integer")
    if (item !== null && typeof item === "object") for (const child of Object.values(item)) pending.push(child)
  }
  return value
}

export function agentHookSurfaces() {
  assertSurfaceMetadata({ hooks: true, rules: false, printed: false })
  return AGENT_HOOK_ADAPTERS.map(({ id, modes }) => ({ id, path: hookTarget(id), shape: hooksOf(id).shape, modes }))
}

const REGISTRY = loadRegistry()
const TOOL = "stop-ai-slop"
function assertSurfaceMetadata(sections) {
  const errors = validateHarnessSurfaces(REGISTRY, sections)
  if (errors.length) throw new Error(`harness registry mismatch: ${errors.join("; ")}`)
}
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

// Validate the complete target set before reading or publishing any plan.
function preflightTargets(root, targets, label) {
  const keys = targets.map((target) => process.platform === "win32" ? resolve(root, target).toLowerCase() : resolve(root, target))
  for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) {
    if (keys[i] === keys[j]) throw new Error(`duplicate ${label} target paths`)
    if (keys[i].startsWith(keys[j] + sep) || keys[j].startsWith(keys[i] + sep)) throw new Error(`overlapping ${label} target paths`)
  }
  for (const target of targets) {
    const path = join(root, target)
    assertNoSymlinkComponents(path)
    assertRegularOrAbsent(path)
  }
}

export function ambiguousMarkers(text, open, close) {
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
  let failed = null
  const exec = (args, cwd) => {
    try { return execFileSync("git", args, { ...GIT_OPTIONS, cwd, encoding: "utf8", maxBuffer: 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] }) }
    catch (error) {
      const noConfig = args[0] === "config" && error.status === 1 && !error.signal && !String(error.stderr ?? "").trim()
      if (!noConfig) failed = error
      throw error
    }
  }
  const result = resolveHooksDir(root, { exec })
  if (failed) throw new Error(`git hooks path lookup failed: ${failed.message}`)
  return result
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
        pkg = parseInstallerJson(noBom)
      } catch (error) {
        if (error instanceof SyntaxError) console.error(T("pkgNotJson", pkgPath))
        else if (error.message === "duplicate JSON key") console.error("slop-gate: package.json contains duplicate keys; file left untouched")
        else console.error(`slop-gate: package.json has invalid or unsupported JSON; file left untouched (${error.message})`)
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
  const adapters = AGENT_HOOK_ADAPTERS.filter(({ optional }) => !optional || epistemic)
  let printed
  try {
    assertSurfaceMetadata({ hooks: true, rules: false, printed: true })
    const targets = adapters.map(({ id }) => hookTarget(id))
    printed = PRINTED_HOOK_SPECS.map((spec) => ({ ...spec, path: hookTarget(spec.id) }))
    preflightTargets(root, targets, "hook")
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
  const mergeHook = (adapter, rel, template) => {
    const { shape, kind } = adapter
    const { snapshot, raw } = readInstallText(root, rel)
    let existing = null
    if (snapshot) {
      if (raw === null) { plans.push({ rel, message: "не UTF-8, пропущен" }); return }
      const text = raw.replace(/^\uFEFF/, "")
      try { existing = parseInstallerJson(text) } catch (error) { plans.push({ rel, message: error instanceof SyntaxError ? "не JSON, пропущен" : "неоднозначный или неподдерживаемый JSON, пропущен" }); return }
      if (existing === null || typeof existing !== "object" || Array.isArray(existing)) { plans.push({ rel, message: "не объект, пропущен" }); return }
    }
    if (existing !== null && collectCommands(existing, { shape }).some(isRecognized)) {
      plans.push({ rel, message: "пропущен (неподтверждённое владение хуком; требуется ручная проверка)" }); return
    }
    let merged
    try { merged = appendHookGroups(existing ?? {}, template, kind === "root-merge") } catch {
      plans.push({ rel, message: "несовместимая структура хуков, пропущен" }); return
    }
    plans.push(planInstallWrite(rel, snapshot, JSON.stringify(merged, null, 2) + "\n", "хук добавлен"))
  }
  try {
    const commands = { "--pre-tool": command, "--stop-check": stopCmd, "--prompt-guard": promptCmd }
    for (const adapter of adapters) {
      const rel = hookTarget(adapter.id)
      const events = {}
      for (const event of adapter.events) {
        const action = { type: "command", command: commands[event.mode] }
        if (adapter.kind === "versioned-exact") {
          action[hooksOf(adapter.id).entryFields.timeoutUnit] = 30
          events[event.name] = [action]
        } else {
          events[event.name] = [{ ...(event.matcher ? { matcher } : {}), hooks: [action] }]
        }
      }
      if (adapter.kind === "versioned-exact") {
        const data = JSON.stringify({ ...(hooksOf(adapter.id).envelope ?? {}), hooks: events }, null, 2) + "\n"
        const { snapshot, raw } = readInstallText(root, rel)
        if (snapshot && raw === null) plans.push({ rel, message: "пропущен (не UTF-8)" })
        else if (snapshot && raw !== data) plans.push({ rel, message: "пропущен (чужой или изменённый конфиг)" })
        else if (snapshot) plans.push({ rel, message: "уже на месте" })
        else plans.push(planInstallWrite(rel, null, data, "создан"))
      } else {
        const template = adapter.kind === "root-merge" ? events : { hooks: events }
        mergeHook(adapter, rel, template)
      }
    }
    applyInstallPlans(root, plans)
  } catch (error) {
    console.error(`slop-gate: не удалось безопасно установить хуки: ${error instanceof Error ? error.message : String(error)}`)
    return 2
  }
  for (const spec of printed) {
    const action = { type: "command", command: "npx stop-ai-slop --pre-tool", ...(spec.timeout === undefined ? {} : { timeout: spec.timeout }) }
    const events = { [spec.event]: [{ matcher: "write_file|replace", hooks: [action] }] }
    console.log(`slop-gate: добавьте в ${spec.path}:`)
    console.log(`"hooks": ${JSON.stringify(events, null, 2)}`)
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
    assertSurfaceMetadata({ hooks: false, rules: true, printed: false })
    const targets = RULE_ADAPTER_SPECS.map((spec) => ruleTarget(spec.id))
    preflightTargets(root, targets, "rule")
  } catch (error) {
    console.error(`slop-gate: не удалось безопасно установить правила: ${error instanceof Error ? error.message : String(error)}`)
    return 2
  }
  const hashMarker = "# stop-ai-slop generated rules"
  const generatedMarker = "Generated by stop-ai-slop"
  const blockOpen = "<!-- >>> stop-ai-slop >>> -->"
  const blockClose = "<!-- <<< stop-ai-slop <<< -->"
  const plans = []
  const planStandalone = (rel, content) => {
    const { snapshot, raw } = readInstallText(root, rel)
    if (snapshot) {
      const message = raw === null ? "пропущен (не UTF-8)" : raw === content ? "уже на месте" : "пропущен (чужой контент)"
      plans.push({ rel, message })
    } else plans.push(planInstallWrite(rel, null, content, "создан"))
  }
  try {
    for (const spec of RULE_ADAPTER_SPECS) {
      const rel = ruleTarget(spec.id)
      if (spec.kind === "cursor") {
        const fields = [
          ["description", "stop-ai-slop — политика комментариев: одна строка, только WHY"],
          ["globs", '"**/*"'],
          ["alwaysApply", "true"],
        ]
        planStandalone(rel, `---\n${fields.map(([key, value]) => `${key}: ${value}\n`).join("")}---\n\n${body}`)
      } else if (spec.kind === "hash" || spec.kind === "generated") {
        const marker = spec.kind === "hash" ? hashMarker : generatedMarker
        planStandalone(rel, `${marker}\n${spec.kind === "generated" ? "\n" : ""}${body}`)
      } else if (spec.kind === "block") {
        const copilotBlock = `${blockOpen}\n# stop-ai-slop\n\n${body}${blockClose}\n`
        const { snapshot, raw } = readInstallText(root, rel)
        if (snapshot && raw === null) plans.push({ rel, message: "пропущен (не UTF-8)" })
        else if (raw !== null && raw.includes("\0")) plans.push({ rel, message: "пропущен (NUL)" })
        else if (raw !== null && ambiguousMarkers(raw, blockOpen, blockClose)) {
          plans.push({ rel, message: "пропущен (неоднозначные маркеры)" })
        } else if (raw !== null && raw.includes(blockOpen)) {
          const start = raw.indexOf(blockOpen), end = raw.indexOf(blockClose, start) + blockClose.length
          const message = raw.slice(start, end) === copilotBlock.trimEnd() ? "уже на месте" : "пропущен (чужой контент)"
          plans.push({ rel, message })
        } else {
          let end = raw?.length ?? 0
          while (end > 0 && raw.charCodeAt(end - 1) === 10) end--
          const content = raw === null ? copilotBlock : raw + "\n".repeat(Math.max(0, 2 - (raw.length - end))) + copilotBlock
          plans.push(planInstallWrite(rel, snapshot, content, snapshot ? "обновлён" : "создан"))
        }
      } else throw new Error(`unsupported rule adapter: ${spec.kind}`)
    }
    applyInstallPlans(root, plans)
  } catch (error) {
    console.error(`slop-gate: не удалось безопасно установить правила: ${error instanceof Error ? error.message : String(error)}`)
    return 2
  }
  return 0
}
