import { execFileSync } from "node:child_process"
import { existsSync, lstatSync } from "node:fs"
import { dirname, join, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { T, rt, currentLang } from "../runtime/i18n.mjs"
import { GIT_OPTIONS, gitToplevel } from "../runtime/git.mjs"
import { parseUnambiguousJson } from "../gate/json.mjs"
import { RULES } from "../rules.mjs"
import { AGENT_HOOK_ADAPTERS, PRINTED_HOOK_SPECS, RULE_ADAPTER_SPECS, validateHarnessSurfaces } from "./harness-surfaces.mjs"
import { readPackageFile, replacePackageFile } from "./file-state/package-file.mjs"
import { ambiguousMarkers, prepareGitHook, preparePrecommit, installGitHook, installPrecommit } from "./file-state/precommit-file.mjs"
import { applyInstallPlans, planInstallWrite, readInstallText } from "./file-state/install-files.mjs"
import { decodeUtf8Strict } from "./file-state/text-snapshot.mjs"
import { sweepStaleTemps } from "./file-state/stable-file.mjs"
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

export function installRoot() {
  return gitToplevel(process.cwd())
}

function quoteShellWord(word) {
  return /^[A-Za-z0-9_./:@%+=,-]+$/.test(word) ? word : `"${word.replaceAll('"', '\\"')}"`
}

function trackedScannerCommand(root) {
  const gitRel = "skill/scripts/scan.mjs"
  try {
    execFileSync("git", ["ls-files", "--error-unmatch", "--", gitRel], { ...GIT_OPTIONS, cwd: root, stdio: ["ignore", "pipe", "pipe"] })
    return `node ${quoteShellWord(`./${gitRel}`)}`
  } catch {
    return null
  }
}

function packageManagerCommand(root) {
  let packageManager = null
  try {
    const match = /"packageManager"\s*:\s*"([^"\r\n]+)"/.exec(readPackageFile(join(root, "package.json")).bytes.toString("utf8"))
    packageManager = match?.[1] ?? null
  } catch {}
  const family = packageManager?.split("@")[0]
  if (family === "pnpm") return "pnpm exec stop-ai-slop"
  if (family === "yarn") return "yarn stop-ai-slop"
  if (family === "npm") return "npx --no-install stop-ai-slop"
  if (existsSync(join(root, "package-lock.json")) || existsSync(join(root, "npm-shrinkwrap.json"))) return "npx --no-install stop-ai-slop"
  if (existsSync(join(root, "pnpm-lock.yaml"))) return "pnpm exec stop-ai-slop"
  if (existsSync(join(root, "yarn.lock"))) return "yarn stop-ai-slop"
  if (existsSync(join(root, "package.json"))) return "npx --no-install stop-ai-slop"
  return null
}

export function portableScannerCommand(root, { allowLocalPaths = false } = {}) {
  const tracked = trackedScannerCommand(root)
  if (tracked !== null) return tracked
  const managed = packageManagerCommand(root)
  if (managed !== null) return managed
  if (allowLocalPaths) return legacyScannerCommand()
  throw new Error(T("installNoPortableCommand"))
}

export function npmScriptCommands() {
  return { staged: "stop-ai-slop --staged", all: "stop-ai-slop scan" }
}

export function legacyNpmScriptValue(value) {
  const match = /^node\s+"([^"\r\n]+)"\s+(--staged(?:\s+--strict)?|scan)\s*$/.exec(value)
  if (!match) return false
  const path = match[1].replaceAll("\\", "/")
  return path === scannerPath() || /(?:^|\/)stop-ai-slop\/(?:skill\/)?scripts\/scan\.mjs$/.test(path)
}

export function agentHookPath(command, modes = ["--pre-tool", "--stop-check"]) {
  if (typeof command !== "string") return null
  const portable = /^(npx --no-install stop-ai-slop|pnpm exec stop-ai-slop|yarn stop-ai-slop)\s+(--pre-tool|--stop-check)\s*$/.exec(command)
  if (portable && modes.includes(portable[2])) return scannerPath()
  const tracked = /^node\s+("?)(\.\/[^"\r\n]+scan\.mjs)\1\s+(--pre-tool|--stop-check)\s*$/.exec(command)
  if (tracked && modes.includes(tracked[3])) return tracked[2]
  const launcher = /^sh\s+"([^"\r\n]+\/pre-tool-native\.sh)"(?:\s+(--stop-check))?\s*$/.exec(command)
  if (launcher && modes.includes(launcher[2] ?? "--pre-tool")) {
    const path = launcher[1].replaceAll("\\", "/")
    const scanner = path.replace(/pre-tool-native\.sh$/, "scan.mjs")
    if (scanner === scannerPath() || /(?:^|\/)stop-ai-slop\/(?:skill\/)?scripts\/scan\.mjs$/.test(scanner)) return path
  }
  const match = /^node\s+"([^"\r\n]+)"\s+(--pre-tool|--stop-check)\s*$/.exec(command)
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

// Reports parse failures itself; returns { value } or null. Callers still validate the object shape.
export function parsePackageJsonDoc(raw, path) {
  const noBom = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
  if (noBom.trim() === "") return { value: {} }
  try {
    return { value: parseInstallerJson(noBom) }
  } catch (error) {
    if (error instanceof SyntaxError) console.error(T("pkgNotJson", path))
    else if (error.message === "duplicate JSON key") console.error(T("pkgDuplicateKeys", path))
    else console.error(T("pkgUnsupportedJson", path, error.message))
    return null
  }
}

export function agentHookSurfaces() {
  assertSurfaceMetadata({ hooks: true, rules: false, printed: false })
  return AGENT_HOOK_ADAPTERS.map(({ id, modes }) => ({ id, path: hookTarget(id), shape: hooksOf(id).shape, modes }))
}

const REGISTRY = loadRegistry()
const TOOL = "stop-ai-slop"
export function assertSurfaceMetadata(sections) {
  const errors = validateHarnessSurfaces(REGISTRY, sections)
  if (errors.length) throw new Error(`harness registry mismatch: ${errors.join("; ")}`)
}
const hooksOf = (id) => {
  const hooks = harness(REGISTRY, id).hooks
  if (hooks === null || hooks === undefined) throw new Error(`stop-ai-slop: harness "${id}" has no hooks config`)
  return hooks
}
export const hookTarget = (id) => renderPath(hooksOf(id).config.project, { tool: TOOL })
export const ruleTarget = (id) => {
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
export function preflightTargets(root, targets, label) {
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

export { ambiguousMarkers }

export const PRECOMMIT_OPEN = `# >>> ${SLOP_GATE_ID} >>>`
export const PRECOMMIT_CLOSE = `# <<< ${SLOP_GATE_ID} <<<`

function legacyScannerCommand() {
  return `node "${scannerPath()}"`
}

function hookExecutionLines(command, args, hookFailure) {
  if (hookFailure !== "open") return `${command} ${args}\nstatus=$?\nif [ "$status" -ne 0 ]; then\n  exit "$status"\nfi\nexit 0\n`
  return `out=$(${command} ${args} 2>&1)\nstatus=$?\nif [ -n "$out" ]; then\n  printf '%s\\n' "$out"\nfi\nif [ "$status" -eq 0 ]; then\n  exit 0\nfi\nif [ "$status" -eq 1 ]; then\n  case "$out" in\n    *"slop-gate:"*) exit 1 ;;\n  esac\n  echo "slop-gate: scanner exited 1 without findings output; commit allowed because hook-failure=open" >&2\n  exit 0\nfi\nif [ "$status" -eq 2 ]; then\n  echo "slop-gate: scanner operational failure (exit 2) blocks even in open mode" >&2\n  exit 2\nfi\necho "slop-gate: scanner unavailable (exit $status); commit allowed because hook-failure=open" >&2\nexit 0\n`
}

export function precommitBlockFor(strict = false, command = legacyScannerCommand(), hookFailure = "closed") {
  return `${PRECOMMIT_OPEN}\n${hookExecutionLines(command, `--staged${strict ? " --strict" : ""}`, hookFailure)}${PRECOMMIT_CLOSE}\n`
}

export function commitMsgBlockFor(strict = false, command = legacyScannerCommand(), hookFailure = "closed") {
  return `${PRECOMMIT_OPEN}\n${hookExecutionLines(command, `--prose --commit-msg --input "$1"${strict ? " --strict" : ""}`, hookFailure)}${PRECOMMIT_CLOSE}\n`
}

function legacyPrecommitBlockFor(strict = false) {
  const abs = scannerPath()
  return `${PRECOMMIT_OPEN}\nif [ ! -f "${abs}" ]; then\n  echo "${T("legacyHookScannerMissingReinstallRu", abs)}" >&2\n  exit 2\nfi\nnode "${abs}" --staged${strict ? " --strict" : ""}\n${PRECOMMIT_CLOSE}\n`
}

function legacyCommitMsgBlockFor(strict = false) {
  const abs = scannerPath()
  return `${PRECOMMIT_OPEN}\nif [ ! -f "${abs}" ]; then\n  echo "${T("legacyHookScannerMissingCommitRu", abs)}" >&2\n  exit 0\nfi\nif ! command -v node >/dev/null 2>&1; then\n  echo "${T("legacyHookNodeMissingCommitRu")}" >&2\n  exit 0\nfi\nout=$(node "${abs}" --prose --commit-msg --input "$1"${strict ? " --strict" : ""} 2>&1)\nstatus=$?\nif [ -n "$out" ]; then\n  printf '%s\\n' "$out"\nfi\nif [ "$status" -eq 0 ]; then\n  exit 0\nfi\nif [ "$status" -eq 1 ]; then\n  case "$out" in\n    *"slop-gate:"*) exit 1 ;;\n  esac\nfi\necho "${T("legacyHookCommitUnavailableRu")}" >&2\nexit 0\n${PRECOMMIT_CLOSE}\n`
}

// Superseded open template, kept so hook blocks installed by older scanner versions stay recognized and replaceable.
function legacyOpenExecutionLines(command, args) {
  return `out=$(${command} ${args} 2>&1)\nstatus=$?\nif [ -n "$out" ]; then\n  printf '%s\\n' "$out"\nfi\nif [ "$status" -eq 0 ]; then\n  exit 0\nfi\nif [ "$status" -eq 1 ]; then\n  case "$out" in\n    *"slop-gate:"*) exit 1 ;;\n  esac\nfi\nif [ "$status" -eq 2 ]; then\n  exit 2\nfi\nexit 0\n`
}

function legacyOpenBlockFor(label, strict, command) {
  const args = label === "commit-msg" ? `--prose --commit-msg --input "$1"${strict ? " --strict" : ""}` : `--staged${strict ? " --strict" : ""}`
  return `${PRECOMMIT_OPEN}\n${legacyOpenExecutionLines(command, args)}${PRECOMMIT_CLOSE}\n`
}

export function gitHookBlockAlternatives(root, label) {
  const blocks = []
  for (const strict of [false, true]) {
    blocks.push((label === "commit-msg" ? legacyCommitMsgBlockFor(strict) : legacyPrecommitBlockFor(strict)).trimEnd())
    blocks.push(legacyOpenBlockFor(label, strict, legacyScannerCommand()).trimEnd())
    for (const failure of ["closed", "open"]) {
      blocks.push((label === "commit-msg" ? commitMsgBlockFor(strict, legacyScannerCommand(), failure) : precommitBlockFor(strict, legacyScannerCommand(), failure)).trimEnd())
    }
  }
  const portableCommands = new Set(["node ./skill/scripts/scan.mjs", "npx --no-install stop-ai-slop", "pnpm exec stop-ai-slop", "yarn stop-ai-slop"])
  try {
    const portable = portableScannerCommand(root)
    if (portable !== legacyScannerCommand()) portableCommands.add(portable)
  } catch {}
  for (const portable of portableCommands) {
    for (const strict of [false, true]) for (const failure of ["closed", "open"]) {
      blocks.push((label === "commit-msg" ? commitMsgBlockFor(strict, portable, failure) : precommitBlockFor(strict, portable, failure)).trimEnd())
      if (failure === "open") blocks.push(legacyOpenBlockFor(label, strict, portable).trimEnd())
    }
  }
  return [...new Set(blocks)]
}


// Round-trips package.json byte layout (BOM, EOL, indent); callers must pass the raw text the snapshot was decoded from.
export function serializeInstallerJson(raw, value) {
  const eol = raw.includes("\r\n") ? "\r\n" : "\n"
  const indent = raw.match(/^[ \t]+(?=")/m)?.[0] ?? null
  const body = indent === null ? JSON.stringify(value) : JSON.stringify(value, null, indent)
  const bom = raw.charCodeAt(0) === 0xfeff ? String.fromCharCode(0xfeff) : ""
  return bom + (eol === "\r\n" ? body.replace(/\n/g, "\r\n") : body) + (/\r?\n$/.test(raw) ? eol : "")
}

function shellPathIsSafe(path) {
  return !/["`$\\\r\n]/.test(path) && (process.platform !== "win32" || !/[%!]/.test(path))
}

function appendHookGroups(existing, template, rootScoped) {
  const merged = { ...existing }
  if (!rootScoped) {
    for (const [key, value] of Object.entries(template)) {
      if (key !== "hooks" && !(key in merged)) merged[key] = value
    }
  }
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
  if (failed) throw failed
  return result
}

export function cmdInstall(strict = false, { allowLocalPaths = false, hookFailure = "closed" } = {}) {
  let root
  try { root = installRoot() } catch (error) {
    console.error(T("gitHooksPathLookupFailed", error instanceof Error ? error.message : String(error)))
    return 2
  }
  const abs = scannerPath()
  let scannerCommand
  try { scannerCommand = portableScannerCommand(root, { allowLocalPaths }) } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 2
  }
  const { staged: stagedBase, all: allCmd } = npmScriptCommands()
  const stagedCmd = `${stagedBase}${strict ? " --strict" : ""}`
  const MARK = PRECOMMIT_OPEN
  const CLOSE = PRECOMMIT_CLOSE
  const block = precommitBlockFor(strict, scannerCommand, hookFailure)
  const commitMsgBlock = commitMsgBlockFor(strict, scannerCommand, hookFailure)
  const pkgPath = join(root, "package.json")
  let hooksDir = null
  try { hooksDir = hooksDirFor(root) } catch (error) {
    console.error(T("gitHooksPathLookupFailed", error instanceof Error ? error.message : String(error)))
    return 2
  }
  sweepStaleTemps(root)
  if (hooksDir !== null) sweepStaleTemps(hooksDir)
  if (scannerCommand.includes(abs) && !shellPathIsSafe(abs)) {
    console.error(T("scannerPathQuoteUnsafe"))
    return 2
  }
  let hookPlan, commitMsgPlan
  try {
    assertNoSymlinkComponents(pkgPath)
    assertRegularOrAbsent(pkgPath)
    if (hooksDir !== null) {
      const hook = join(hooksDir, "pre-commit")
      const commitMsgHook = join(hooksDir, "commit-msg")
      assertNoSymlinkComponents(hook)
      assertRegularOrAbsent(hook)
      assertNoSymlinkComponents(commitMsgHook)
      assertRegularOrAbsent(commitMsgHook)
      hookPlan = preparePrecommit(hook, block, gitHookBlockAlternatives(root, "pre-commit"), MARK, CLOSE)
      commitMsgPlan = prepareGitHook(commitMsgHook, commitMsgBlock, gitHookBlockAlternatives(root, "commit-msg"), MARK, CLOSE, "commit-msg")
    }
  } catch (error) {
    console.error(T("installGateFailedRu", error instanceof Error ? error.message : String(error)))
    return 2
  }
  if (existsSync(pkgPath)) {
    let snapshot, raw
    try { snapshot = readPackageFile(pkgPath) } catch (error) {
      console.error(T("packageReadFailedRu", error.message))
      return 2
    }
    try { raw = decodeUtf8Strict(snapshot.bytes) } catch { raw = null }
    if (raw === null) {
      console.error(T("packageInvalidUtf8"))
      return 2
    }
    const parsed = parsePackageJsonDoc(raw, pkgPath)
    if (parsed === null) return 2
    const pkg = parsed.value
    if (typeof pkg !== "object" || pkg === null || Array.isArray(pkg)) {
      console.error(T("pkgNotJson", pkgPath))
      return 2
    }
    if (pkg.scripts === undefined) pkg.scripts = {}
    else if (typeof pkg.scripts !== "object" || pkg.scripts === null || Array.isArray(pkg.scripts)) {
      console.error(T("packageScriptsMustBeObject"))
      return 2
    }
    const before = JSON.stringify(pkg.scripts)
    const had = Object.prototype.hasOwnProperty.call(pkg.scripts, "stop-ai-slop")
    const desired = [["stop-ai-slop", stagedCmd], ["stop-ai-slop:all", allCmd]]
    const conflicts = desired.filter(([key, value]) => Object.prototype.hasOwnProperty.call(pkg.scripts, key) && pkg.scripts[key] !== value && !(typeof pkg.scripts[key] === "string" && legacyNpmScriptValue(pkg.scripts[key])))
    if (conflicts.length > 0) {
      console.error(T("packageScriptsConflictRu", conflicts.map(([key]) => key).join(", ")))
      return 2
    }
    for (const [key, value] of desired) if (!Object.prototype.hasOwnProperty.call(pkg.scripts, key) || (typeof pkg.scripts[key] === "string" && legacyNpmScriptValue(pkg.scripts[key]))) pkg.scripts[key] = value
    if (JSON.stringify(pkg.scripts) === before) console.log(T("packageScriptsAlreadyRu"))
    else {
      const updated = serializeInstallerJson(raw, pkg)
      try { replacePackageFile(pkgPath, snapshot, updated) } catch (error) {
        console.error(T("packageWriteFailedRu", error.message))
        return 2
      }
      console.log(T("packageScriptsUpdatedRu", had))
    }
  } else {
    console.log(T("packageMissingSkipRu"))
  }
  if (hooksDir === null) {
    console.log(T("gitMissingSkipRu"))
    return 0
  }
  const hookPath = join(hooksDir, "pre-commit")
  let action
  try {
    action = installPrecommit(hookPath, hookPlan)
  } catch (error) {
    console.error(T("hookWriteFailedRu", "pre-commit", hookPath, error.message))
    return 2
  }
  if (action === "created") console.log(T("hookCreatedRu", "pre-commit"))
  else if (action === "appended") console.log(T("hookAppendedRu", "pre-commit"))
  else console.log(T("hookBlockUpdatedRu", "pre-commit", SLOP_GATE_ID))
  const commitMsgPath = join(hooksDir, "commit-msg")
  let commitMsgAction
  try {
    commitMsgAction = installGitHook(commitMsgPath, commitMsgPlan, "commit-msg")
  } catch (error) {
    console.error(T("hookWriteFailedRu", "commit-msg", commitMsgPath, error.message))
    return 2
  }
  if (commitMsgAction === "created") console.log(T("hookCreatedRu", "commit-msg"))
  else if (commitMsgAction === "appended") console.log(T("hookAppendedRu", "commit-msg"))
  else console.log(T("hookBlockUpdatedRu", "commit-msg", SLOP_GATE_ID))
  return 0
}

export function cmdInstallHooks(epistemic = false, { allowLocalPaths = false } = {}) {
  const root = installRoot()
  const adapters = AGENT_HOOK_ADAPTERS.filter(({ optional }) => !optional || epistemic)
  const abs = scannerPath()
  const useNative = process.env.STOP_AI_SLOP_EXPERIMENTAL_NATIVE === "1" && process.platform !== "win32"
  const launcher = abs.replace(/scan\.mjs$/, "pre-tool-native.sh")
  if (!shellPathIsSafe(useNative ? launcher : abs)) {
    console.error(T("hookPathQuoteUnsafe"))
    return 2
  }
  let portable = null
  if (!useNative) {
    try { portable = portableScannerCommand(root, { allowLocalPaths }) } catch (error) {
      console.error(error instanceof Error ? error.message : String(error))
      return 2
    }
  }
  const command = useNative ? `sh "${launcher}"` : `${portable} --pre-tool`
  const stopCmd = useNative ? `sh "${launcher}" --stop-check` : `${portable} --stop-check`
  const matcher = "Write|Edit|MultiEdit|write_file|replace|apply_patch"
  const commands = { "--pre-tool": command, "--stop-check": stopCmd }
  const isRecognized = (cmd) => agentHookPath(cmd) !== null
  const mergeHook = (adapter, template, plans) => {
    const { shape, kind } = adapter
    const { rel, snapshot, raw } = hookTargetInput(root, adapter)
    let existing = null
    if (snapshot) {
      if (raw === null) { plans.push({ rel, message: T("planNotUtf8SkippedRu") }); return }
      const parsed = parseHookConfigDoc(raw)
      if (parsed.error) { plans.push({ rel, message: hookConfigSkipMessage(parsed.error) }); return }
      existing = parsed.doc
    }
    if (existing !== null && kind === "versioned-flat" && existing.version !== undefined && existing.version !== hooksOf(adapter.id).envelope?.version) {
      plans.push({ rel, message: T("planUnsupportedVersionRu") }); return
    }
    if (existing !== null) {
      const found = collectCommands(existing, { shape })
      if (found.some(isRecognized)) {
        const missing = adapter.modes.filter((mode) => !found.some((cmd) => agentHookPath(cmd, [mode]) !== null))
        plans.push({
          rel,
          message: missing.length === 0
            ? T("planUnconfirmedOwnershipRu")
            : T("planMissingModesRu", missing.join(", ")),
        })
        return
      }
    }
    let merged
    try { merged = appendHookGroups(existing ?? {}, template, kind === "root-merge") } catch {
      plans.push({ rel, message: T("planIncompatibleHooksRu") }); return
    }
    plans.push(planInstallWrite(rel, snapshot, JSON.stringify(merged, null, 2) + "\n", T("planHookAddedRu")))
  }
  const code = runHookPlans(root, adapters, { printed: true, action: T("actionInstallHooksRu") }, (adapter, plans) => {
    const rel = hookTarget(adapter.id)
    const events = {}
    for (const event of adapter.events) {
      const action = { type: "command", command: commands[event.mode], ...(adapter.entryFields ?? {}) }
      if (adapter.kind === "versioned-exact") {
        action[hooksOf(adapter.id).entryFields.timeoutUnit] = 30
        events[event.name] = [action]
      } else if (adapter.kind === "versioned-flat") {
        // Cursor flat entries take `timeout` in seconds; registry timeoutUnit pins the unit.
        events[event.name] = [{ ...action, timeout: 30, ...(event.matcher ? { matcher } : {}) }]
      } else {
        events[event.name] = [{ ...(event.matcher ? { matcher } : {}), hooks: [action] }]
      }
    }
    if (adapter.kind === "versioned-flat") {
      mergeHook(adapter, { ...hooksOf(adapter.id).envelope, hooks: events }, plans)
    } else if (adapter.kind === "versioned-exact") {
      const data = JSON.stringify({ ...(hooksOf(adapter.id).envelope ?? {}), hooks: events }, null, 2) + "\n"
      const { snapshot, raw } = readInstallText(root, rel)
      if (snapshot && raw === null) plans.push({ rel, message: T("planSkippedNotUtf8Ru") })
      else if (snapshot && raw !== data) plans.push({ rel, message: T("planForeignOrModifiedRu") })
      else if (snapshot) plans.push({ rel, message: T("planAlreadyInPlaceRu") })
      else plans.push(planInstallWrite(rel, null, data, T("planCreatedRu")))
    } else {
      const template = adapter.kind === "root-merge" ? events : { hooks: events }
      mergeHook(adapter, template, plans)
    }
  })
  if (code !== 0) return code
  for (const spec of PRINTED_HOOK_SPECS.map((s) => ({ ...s, path: hookTarget(s.id) }))) {
    const action = { type: "command", command: "npx stop-ai-slop --pre-tool", ...(spec.timeout === undefined ? {} : { timeout: spec.timeout }) }
    const events = { [spec.event]: [{ matcher: "write_file|replace", hooks: [action] }] }
    console.log(T("printedHookIntro", spec.path))
    console.log(`"hooks": ${JSON.stringify(events, null, 2)}`)
  }
  return 0
}

// Rules-doc wording (sync: messages.mjs gatePolicy, skill/SKILL.md); local bilingual table because messages.mjs owns only compact gatePolicy.
const RULES_DOC_TEXT = {
  en: {
    title: "# stop-ai-slop — comment policy",
    intro: "A comment is at most one line and only a non-obvious external constraint, invariant, or workaround. The retelling of the diff lives in the commit, a test's WHY lives in its name.",
    rulesHeading: "## Rules",
    insteadLabel: "Instead:",
    antiBypassHeading: "## Anti-bypass",
    antiBypass: "Do not bypass the gate via cosmetic rephrasing, skipped tests (.skip/#[ignore]), empty catch {} blocks, or weakening the config; if blocked, pause and ask the user.",
    verificationHeading: "## Verification",
    verification: "npx stop-ai-slop scan . — full scan; npx stop-ai-slop --staged — staged lines; npx stop-ai-slop --harness --format agent — all layers (comments + integrity + arch + drift).",
    cursorDescription: "stop-ai-slop — comment policy: one line, only WHY",
  },
  ru: {
    title: "# stop-ai-slop — политика комментариев",
    intro: "Комментарий — максимум одна строка и только неочевидное внешнее ограничение, инвариант или воркэраунд. Пересказ диффа живёт в коммите, WHY теста — в его имени.",
    rulesHeading: "## Правила",
    insteadLabel: "Вместо:",
    antiBypassHeading: "## Анти-обход",
    antiBypass: "Не обходите гейт косметическим перефразированием, пропусками тестов (.skip/#[ignore]), пустыми catch {} или ослаблением конфига; при конфликте остановитесь и спросите пользователя.",
    verificationHeading: "## Проверка",
    verification: "npx stop-ai-slop scan . — полный скан; npx stop-ai-slop --staged — staged-строки; npx stop-ai-slop --harness --format agent — все слои (comments + integrity + arch + drift).",
    cursorDescription: "stop-ai-slop — политика комментариев: одна строка, только WHY",
  },
}
const rd = (key) => (currentLang() === "ru" ? RULES_DOC_TEXT.ru : RULES_DOC_TEXT.en)[key]

export function generateRulesContent() {
  const lines = [
    rd("title"),
    "",
    rd("intro"),
    "",
    rd("rulesHeading"),
    "",
  ]
  for (const rule of RULES) {
    const message = rt(rule.id, "message") ?? rule.message
    const instead = rt(rule.id, "instead") ?? rule.instead
    lines.push(`- \`${rule.id}\` (${rule.severity}): ${message}${instead ? ` ${rd("insteadLabel")} ${instead}` : ""}`)
  }
  lines.push(
    "",
    rd("antiBypassHeading"),
    "",
    rd("antiBypass"),
    "",
    rd("verificationHeading"),
    "",
    rd("verification"),
  )
  return lines.join("\n") + "\n"
}

export const RULES_BLOCK_OPEN = "<!-- >>> stop-ai-slop >>> -->"
export const RULES_BLOCK_CLOSE = "<!-- <<< stop-ai-slop <<< -->"

// Single source for the bytes --install-rules writes, so --uninstall-rules can recognize exactly what we added.
export function ruleInstallContent(spec, body) {
  if (spec.kind === "cursor") {
    const fields = [
      ["description", rd("cursorDescription")],
      ["globs", '"**/*"'],
      ["alwaysApply", "true"],
    ]
    // Lang-neutral needle prefix: matches both ru and en titles so uninstall recognizes files written in either lang.
    return { shape: "file", needle: "stop-ai-slop —", content: `---\n${fields.map(([key, value]) => `${key}: ${value}\n`).join("")}---\n\n${body}` }
  }
  if (spec.kind === "hash" || spec.kind === "generated") {
    const needle = spec.kind === "hash" ? "# stop-ai-slop generated rules" : "Generated by stop-ai-slop"
    return { shape: "file", needle, content: `${needle}\n${spec.kind === "generated" ? "\n" : ""}${body}` }
  }
  if (spec.kind === "block") {
    return { shape: "block", open: RULES_BLOCK_OPEN, close: RULES_BLOCK_CLOSE, block: `${RULES_BLOCK_OPEN}\n# stop-ai-slop\n\n${body}${RULES_BLOCK_CLOSE}\n` }
  }
  throw new Error(`unsupported rule adapter: ${spec.kind}`)
}

export function preflightHookTargets(root, adapters, { printed = false } = {}) {
  assertSurfaceMetadata({ hooks: true, rules: false, printed })
  preflightTargets(root, adapters.map(({ id }) => hookTarget(id)), "hook")
}

export function hookTargetInput(root, adapter) {
  const rel = hookTarget(adapter.id)
  const { snapshot, raw } = readInstallText(root, rel)
  return { rel, snapshot, raw }
}

export function parseHookConfigDoc(raw) {
  const text = raw.replace(/^\uFEFF/, "")
  let doc
  try { doc = parseInstallerJson(text) } catch (error) { return { error: error instanceof SyntaxError ? "syntax" : "invalid" } }
  if (doc === null || typeof doc !== "object" || Array.isArray(doc)) return { error: "not-object" }
  return { doc }
}

export function hookConfigSkipMessage(error) {
  return error === "syntax" ? T("hookConfigNotJsonRu") : error === "not-object" ? T("hookConfigNotObjectRu") : T("hookConfigAmbiguousJsonRu")
}

// Shared preflight/plan/apply driver; planFor fills plans per adapter or rule spec.
export function runHookPlans(root, adapters, { printed = false, action }, planFor) {
  try {
    preflightHookTargets(root, adapters, { printed })
  } catch (error) {
    console.error(T("installSafeActionFailedRu", action, error instanceof Error ? error.message : String(error)))
    return 2
  }
  const plans = []
  try {
    for (const adapter of adapters) planFor(adapter, plans)
    applyInstallPlans(root, plans)
  } catch (error) {
    console.error(T("installSafeActionFailedRu", action, error instanceof Error ? error.message : String(error)))
    return 2
  }
  return 0
}

export function preflightRuleTargets(root) {
  assertSurfaceMetadata({ hooks: false, rules: true, printed: false })
  preflightTargets(root, RULE_ADAPTER_SPECS.map((spec) => ruleTarget(spec.id)), "rule")
}

export function ruleTargetInput(root, spec, body) {
  const rel = ruleTarget(spec.id)
  const content = ruleInstallContent(spec, body)
  const { snapshot, raw } = readInstallText(root, rel)
  return { rel, content, snapshot, raw }
}

// Classifies a marker-block rules file; "ours" carries the exact span install wrote.
export function ruleBlockState(raw, content) {
  if (raw.includes("\0")) return { kind: "nul" }
  if (ambiguousMarkers(raw, content.open, content.close)) return { kind: "ambiguous" }
  if (!raw.includes(content.open)) return { kind: "absent" }
  const start = raw.indexOf(content.open)
  const end = raw.indexOf(content.close, start) + content.close.length
  return raw.slice(start, end) === content.block.trimEnd() ? { kind: "ours", start, end } : { kind: "foreign" }
}

// Shared rules-surface driver; planFor receives (spec, targetInput, plans) per adapter.
export function runRuleSurface(root, action, planFor) {
  const body = generateRulesContent()
  try {
    preflightRuleTargets(root)
  } catch (error) {
    console.error(T("installSafeActionFailedRu", action, error instanceof Error ? error.message : String(error)))
    return 2
  }
  const plans = []
  try {
    for (const spec of RULE_ADAPTER_SPECS) planFor(spec, ruleTargetInput(root, spec, body), plans)
    applyInstallPlans(root, plans)
  } catch (error) {
    console.error(T("installSafeActionFailedRu", action, error instanceof Error ? error.message : String(error)))
    return 2
  }
  return 0
}

export function cmdInstallRules() {
  const root = installRoot()
  return runRuleSurface(root, T("actionInstallRulesRu"), (spec, { rel, content, snapshot, raw }, plans) => {
    if (content.shape === "file") {
      if (snapshot) {
        const message = raw === null ? T("planSkippedNotUtf8Ru") : raw === content.content ? T("planAlreadyInPlaceRu") : T("planForeignContentRu")
        plans.push({ rel, message })
      } else plans.push(planInstallWrite(rel, null, content.content, T("planCreatedRu")))
      return
    }
    const copilotBlock = content.block
    if (snapshot && raw === null) plans.push({ rel, message: T("planSkippedNotUtf8Ru") })
    else if (raw !== null) {
      const state = ruleBlockState(raw, content)
      if (state.kind === "nul") plans.push({ rel, message: T("planNulRu") })
      else if (state.kind === "ambiguous") plans.push({ rel, message: T("planAmbiguousMarkersRu") })
      else if (state.kind === "foreign") plans.push({ rel, message: T("planForeignContentRu") })
      else if (state.kind === "ours") plans.push({ rel, message: T("planAlreadyInPlaceRu") })
      else {
        let end = raw.length
        while (end > 0 && raw.charCodeAt(end - 1) === 10) end--
        const next = raw + "\n".repeat(Math.max(0, 2 - (raw.length - end))) + copilotBlock
        plans.push(planInstallWrite(rel, snapshot, next, T("planUpdatedRu")))
      }
    } else {
      plans.push(planInstallWrite(rel, snapshot, copilotBlock, T("planCreatedRu")))
    }
  })
}
