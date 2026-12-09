import { lstatSync } from "node:fs"
import { resolve } from "node:path"
import { profileFor } from "../profiles.mjs"
import { addedFromToolArgs, configFindings, extractPatchDeltas, formatFindings, isReadOnlyToolName, locateViolations, normalizeToolArgs, patchParseFailed, preToolExtraErrors, shapeTool } from "./gate.mjs"
import { appendAudit } from "./audit.mjs"
import { isCodePath } from "../detect.mjs"
import { readScannable } from "../runtime/diskio.mjs"
import { gitToplevel, scanRel } from "../runtime/git.mjs"
import { loadBaseline, maskBaselined } from "../baseline.mjs"
import { failsGate, findingsToText, printFindings } from "../runtime/report.mjs"
import { printFixSuggestions } from "../ops/fixsuggest.mjs"
import { recordBlock, recordPass } from "./spinner.mjs"
import { loadConfig } from "../runtime/config.mjs"
import { readInputStream } from "./input.mjs"
import { parseHookObject } from "./json.mjs"
import { T } from "../runtime/i18n.mjs"

function configOrError(root) {
  try { return { config: loadConfig(root) } } catch (error) {
    process.stderr.write(`${T("hookConfigReadFailed", error instanceof Error ? error.message : String(error))}\n`)
    return { error: true }
  }
}

export async function cmdStdinPath(fixSuggestions = false) {
  let payload
  try { payload = await readInputStream(process.stdin) } catch (error) {
    process.stderr.write(`${T("slopError", error.message)}\n`)
    return 2
  }
  let filePath = null
  let payloadCwd
  try {
    const parsed = parseHookObject(payload)
    filePath = parsed?.tool_input?.file_path ?? parsed?.tool_input?.filePath ?? null
    payloadCwd = typeof parsed?.cwd === "string" && parsed.cwd !== "" ? parsed.cwd : undefined
  } catch (error) {
    process.stderr.write(`${T("hookInvalidPayload", error.message)}\n`)
    return 2
  }
  if (typeof filePath !== "string" || filePath === "") return 0
  let root
  try { root = gitToplevel(payloadCwd ?? process.cwd()) } catch (error) {
    process.stderr.write(`${T("hookGitRootFailed", error instanceof Error ? error.message : String(error))}\n`)
    return 2
  }
  if (profileFor(filePath) === null) return 0
  if (lstatSync(filePath, { throwIfNoEntry: false }) === undefined) {
    process.stderr.write(`${T("hookNothingScanned", filePath, "file vanished before the scan")}\n`)
    return 0
  }
  const text = readScannable(filePath)
  if (text === null) {
    process.stderr.write(`${T("hookNothingScanned", filePath, "file is unreadable, oversize, or binary")}\n`)
    return 0
  }
  const loaded = configOrError(root)
  if (loaded.error) return 2
  const findings = configFindings(root, filePath, text.replaceAll("\r\n", "\n").split("\n"), false, loaded.config).map(
    (f) => ({ ...f, rel: scanRel(root, resolve(filePath)) }),
  )
  let baseline
  try { baseline = loadBaseline(root) } catch (error) {
    process.stderr.write(`${T("hookBaselineReadFailed", error instanceof Error ? error.message : String(error))}\n`)
    return 2
  }
  const fresh = maskBaselined(baseline, findings, true)
  if (fixSuggestions) printFixSuggestions(root, fresh, "text")
  if (failsGate(fresh, false)) {
    // Claude Code delivers hook stderr to the model only on exit 2
    process.stderr.write(findingsToText(fresh) + "\n")
    return 2
  }
  printFindings(fresh)
  return 0
}

export function preToolPatch(ti, cwd, copilotNative = false) {
  const text = [ti.command, ti.input, ti.patch, ti.text].find((v) => typeof v === "string")
  if (text === undefined) {
    // A tool named apply_patch without a payload in any known field is a dialect we cannot read.
    process.stderr.write(`${T("hookPatchUnevaluated")}\n`)
    appendAudit({ verdict: "unevaluated", tool: "apply_patch", filePath: null })
    return 0
  }
  const deltas = extractPatchDeltas(text)
  if (deltas.length === 0) {
    if (patchParseFailed(text, deltas)) {
      process.stderr.write(`${T("hookPatchUnevaluated")}\n`)
      appendAudit({ verdict: "unevaluated", tool: "apply_patch", filePath: null })
    }
    return 0
  }
  const root = payloadRoot(cwd)
  const loaded = configOrError(root)
  if (loaded.error) return 2
  const config = loaded.config
  const denyMessages = []
  for (const { filePath, added } of deltas) {
    const commentErrors = isCodePath(filePath) ? configFindings(root, filePath, added, true, config).filter((v) => v.severity === "error") : []
    const violations = [...commentErrors, ...preToolExtraErrors(filePath, added)]
    if (violations.length > 0) {
      // V4A patches carry no line numbers, so an index would be a false anchor
      const msg = formatFindings(filePath, violations.map((v) => ({ ...v, lineNo: null })), "slop-gate")
      const breaker = recordBlock(filePath, violations.map((v) => v.rule), { root })
      denyMessages.push(msg + (breaker.tripped ? "\n" + breaker.banner : ""))
    } else {
      recordPass(filePath, { root })
    }
  }
  if (denyMessages.length === 0) return 0
  return writeDeny(denyMessages.join("\n"), copilotNative)
}

// Copilot native sends camelCase, PascalCase PreToolUse and Claude snake_case; args may be a JSON string.
export function normalizeHookEnvelope(payload) {
  if (payload === null || typeof payload !== "object") return { toolName: undefined, toolInput: {}, cwd: undefined, copilotNative: false }
  const copilotNative = typeof payload.toolName === "string" && payload.tool_name === undefined
  let toolInput = copilotNative ? payload.toolArgs : payload.tool_input
  if (typeof toolInput === "string") {
    try { toolInput = JSON.parse(toolInput) } catch { toolInput = {} }
  }
  if (toolInput === null || typeof toolInput !== "object" || Array.isArray(toolInput)) toolInput = {}
  const cwd = typeof payload.cwd === "string" && payload.cwd !== "" ? payload.cwd : undefined
  return { toolName: copilotNative ? payload.toolName : payload.tool_name, toolInput, cwd, copilotNative }
}

// Hook hosts do not pin the process cwd; the payload cwd is the session project dir per Copilot/Claude docs.
function payloadRoot(cwd) {
  return gitToplevel(typeof cwd === "string" ? cwd : process.cwd())
}

// Copilot merges stdout deny-JSON with the exit-2 deny; snake_case stays stderr-only since Claude and PascalCase Copilot are indistinguishable.
function writeDeny(msg, copilotNative) {
  process.stderr.write(msg + "\n")
  if (copilotNative) process.stdout.write(JSON.stringify({ permissionDecision: "deny", permissionDecisionReason: msg }) + "\n")
  return 2
}

export async function cmdPreTool() {
  let raw
  try { raw = await readInputStream(process.stdin) } catch (error) {
    process.stderr.write(`${T("slopError", error.message)}\n`)
    return 2
  }
  let payload
  try {
    payload = parseHookObject(raw)
  } catch (error) {
    process.stderr.write(`${T("hookInvalidPayload", error.message)}\n`)
    return 2
  }
  const envelope = normalizeHookEnvelope(payload)
  const ti = envelope.toolInput
  const shaped = shapeTool(envelope.toolName, ti)
  if (shaped === null) {
    if (!isReadOnlyToolName(envelope.toolName)) {
      process.stderr.write(`${T("hookUnknownTool", String(envelope.toolName ?? "").slice(0, 80))}\n`)
      appendAudit({ verdict: "unevaluated", tool: String(envelope.toolName ?? "").slice(0, 80), filePath: null })
    }
    return 0
  }
  if (shaped === "apply_patch") return preToolPatch(ti, envelope.cwd, envelope.copilotNative)
  const root = payloadRoot(envelope.cwd)
  const loaded = configOrError(root)
  if (loaded.error) return 2
  const config = loaded.config
  const extracted = addedFromToolArgs(shaped, normalizeToolArgs(ti), {
    includeGenerated: config?.scanGenerated === true,
    keepGenerated: true,
  })
  if (extracted === null) return 0
  const commentErrors = isCodePath(extracted.filePath)
    ? configFindings(root, extracted.filePath, extracted.added, true, config).filter((v) => v.severity === "error")
    : []
  const rawViolations = [...commentErrors, ...preToolExtraErrors(extracted.filePath, extracted.added)]
  const violations = locateViolations(rawViolations, extracted.lineNos)
  if (violations.length === 0) {
    recordPass(extracted.filePath, { root })
    return 0
  }
  const msg = formatFindings(extracted.filePath, violations, "slop-gate")
  const breaker = recordBlock(extracted.filePath, violations.map((v) => v.rule), { root })
  return writeDeny(msg + (breaker.tripped ? "\n" + breaker.banner : ""), envelope.copilotNative)
}

// Dialect contract spec; gate.mjs implements, crates/slop-hook mirrors; dialects.mjs test pins rows.
export const PAYLOAD_DIALECTS = Object.freeze({
  // tool_name is lowercased before matching; aliases rename before the mutating set.
  toolNameAliases: Object.freeze({ write_file: "write", replace: "edit" }),
  mutatingToolNames: Object.freeze(["edit", "write", "multiedit"]),
  applyPatchToolName: "apply_patch",
  // Unanchored alternation tested against the lowercased tool_name; a hit returns null (skip) before shape inference.
  readOnlyNamePattern: "read|view|grep|search|glob|list|ls|bash|shell|exec|run|fetch|web|think|todo|plan",
  pathFields: Object.freeze(["file_path", "filePath"]),
  writeContentField: "content",
  editStringFields: Object.freeze({
    old: ["old_string", "oldString", "old_str"],
    new: ["new_string", "newString", "new_str"],
  }),
  // edits[] entries accept only snake_case old_string/new_string or camelCase oldString/newString — no *_str spellings.
  multiEditField: "edits",
  multiEditEntryFields: Object.freeze({ old: ["old_string", "oldString"], new: ["new_string", "newString"] }),
  // First string among these fields is scanned for the V4A patch marker.
  patchTextFields: Object.freeze(["command", "input", "patch", "text"]),
  patchMarker: "*** Begin Patch",
})
