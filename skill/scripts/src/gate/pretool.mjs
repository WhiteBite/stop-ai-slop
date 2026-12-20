import { lstatSync } from "node:fs"
import { resolve } from "node:path"
import { profileFor } from "../profiles.mjs"
import { addedFromToolArgs, configFindings, destructiveDdlGateFindings, extractCompletePatchFiles, extractPatchDeltas, formatFindings, isReadOnlyToolName, locateViolations, normalizeToolArgs, patchParseFailed, postEditContent, preToolExtraErrors, protectedPathHit, shapeTool, uiFloorGateFindings } from "./gate.mjs"
import { appendAudit } from "./audit.mjs"
import { isCodePath } from "../detect.mjs"
import { readDisk, readScannable } from "../runtime/diskio.mjs"
import { isUiFile } from "../layers/ui/checks.mjs"
import { isMigrationPath } from "../layers/infra/destructive-ddl.mjs"
import { gitToplevel, scanRel } from "../runtime/git.mjs"
import { loadBaseline, maskBaselined } from "../baseline.mjs"
import { failsGate, findingsToText, printFindings, sanitizeRepoPath, sanitizeQuotedSnippet } from "../runtime/report.mjs"
import { printFixSuggestions } from "../ops/fixsuggest.mjs"
import { recordBlock, recordPass } from "./spinner.mjs"
import { loadConfig } from "../runtime/config.mjs"
import { readInputStream } from "./input.mjs"
import { parseHookObject } from "./json.mjs"
import { T } from "../runtime/i18n.mjs"
import { isSupplyChainTarget } from "../integrity/security.mjs"
import { shellBypassFinding } from "../integrity/stop-check.mjs"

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
  const fileBase = payloadCwd ?? process.cwd()
  const diskPath = resolve(fileBase, filePath)
  if (lstatSync(diskPath, { throwIfNoEntry: false }) === undefined) {
    process.stderr.write(`${T("hookNothingScanned", sanitizeRepoPath(filePath), "file vanished before the scan")}\n`)
    return 0
  }
  const text = readScannable(diskPath)
  if (text === null) {
    process.stderr.write(`${T("hookNothingScanned", sanitizeRepoPath(filePath), "file is unreadable, oversize, or binary")}\n`)
    return 0
  }
  const loaded = configOrError(root)
  if (loaded.error) return 2
  const findings = configFindings(root, filePath, text.replaceAll("\r\n", "\n").split("\n"), false, loaded.config, diskPath).map(
    (f) => ({ ...f, rel: scanRel(root, diskPath) }),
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
  const completeFiles = extractCompletePatchFiles(text, (filePath) => readDisk(resolve(root, filePath)), (filePath) => isUiFile(filePath) || isMigrationPath(filePath))
  const uiUnevaluated = new Set()
  for (const { filePath } of deltas) {
    if (isUiFile(filePath) && !completeFiles.has(filePath)) uiUnevaluated.add(filePath)
  }
  for (const filePath of uiUnevaluated) auditUnevaluated("apply_patch", filePath, T("hookUiUnevaluated", sanitizeRepoPath(filePath)))
  const protectedHit = deltas.find(({ filePath }) => protectedPathHit(filePath))
  if (protectedHit !== undefined) {
    appendAudit({ verdict: "deny", tool: "apply_patch", filePath: protectedHit.filePath })
    return writeDeny(T("hookProtectedPath", sanitizeRepoPath(protectedHit.filePath)), copilotNative)
  }
  for (const { filePath, added } of deltas) {
    const commentErrors = isCodePath(filePath) ? configFindings(root, filePath, added, true, config).filter((v) => v.severity === "error") : []
    const uiErrors = uiFloorGateFindings(root, filePath, completeFiles.get(filePath), config)
    // V4A updates cannot scope added lines, so reconstructed migration files scan in degraded whole-file mode.
    const ddlText = completeFiles.get(filePath)
    const ddlErrors = destructiveDdlGateFindings(
      filePath,
      ddlText,
      typeof ddlText === "string" ? ddlText.split("\n").map((_, i) => i + 1) : null,
      config,
    )
    const violations = [...commentErrors, ...preToolExtraErrors(filePath, added), ...uiErrors, ...ddlErrors]
    if (violations.length > 0) {
      // V4A deltas lack line numbers; reconstructed UI and migration findings already carry post-edit lines.
      const msg = formatFindings(filePath, violations.map((v) => uiErrors.includes(v) || ddlErrors.includes(v) ? v : { ...v, lineNo: null }), "slop-gate")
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

function auditUnevaluated(tool, filePath, message) {
  process.stderr.write(`${message}
`)
  appendAudit({ verdict: "unevaluated", tool, filePath })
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
  // only an apply_patch-shaped payload escapes the scan; a Begin Patch marker in a Bash command is not a patch
  if (shaped !== "apply_patch" && typeof ti.command === "string") {
    const bypass = shellBypassFinding(ti.command)
    if (bypass !== null) {
      appendAudit({ verdict: "deny", tool: String(envelope.toolName ?? "").slice(0, 80), filePath: null })
      return writeDeny(T("hookShellBypass", bypass.tag, sanitizeQuotedSnippet(ti.command, 80)), envelope.copilotNative)
    }
  }
  if (shaped === null) {
    if (!isReadOnlyToolName(envelope.toolName)) {
      process.stderr.write(`${T("hookUnknownTool", sanitizeQuotedSnippet(String(envelope.toolName ?? ""), 80))}\n`)
      appendAudit({ verdict: "unevaluated", tool: String(envelope.toolName ?? "").slice(0, 80), filePath: null })
    }
    return 0
  }
  if (shaped === "apply_patch") return preToolPatch(ti, envelope.cwd, envelope.copilotNative)
  const root = payloadRoot(envelope.cwd)
  const loaded = configOrError(root)
  if (loaded.error) return 2
  const config = loaded.config
  const normalized = normalizeToolArgs(ti)
  if (protectedPathHit(normalized.filePath)) {
    appendAudit({ verdict: "deny", tool: String(envelope.toolName ?? shaped).slice(0, 80), filePath: normalized.filePath })
    return writeDeny(T("hookProtectedPath", sanitizeRepoPath(normalized.filePath)), envelope.copilotNative)
  }
  const fileBase = envelope.cwd ?? process.cwd()
  const extracted = addedFromToolArgs(shaped, normalized, {
    includeGenerated: config?.scanGenerated === true,
    keepGenerated: true,
    pathBase: fileBase,
  })
  if (extracted === null) {
    const filePath = typeof normalized.filePath === "string" && normalized.filePath !== "" ? normalized.filePath : null
    if (filePath !== null && (isCodePath(filePath) || isSupplyChainTarget(filePath))) {
      const tool = String(envelope.toolName ?? shaped).slice(0, 80)
      auditUnevaluated(tool, filePath, T("hookMutationUnevaluated", sanitizeQuotedSnippet(tool, 80)))
    }
    return 0
  }
  if (protectedPathHit(extracted.filePath)) {
    appendAudit({ verdict: "deny", tool: String(envelope.toolName ?? shaped).slice(0, 80), filePath: extracted.filePath })
    return writeDeny(T("hookProtectedPath", sanitizeRepoPath(extracted.filePath)), envelope.copilotNative)
  }
  const commentErrors = isCodePath(extracted.filePath)
    ? configFindings(root, extracted.filePath, extracted.added, true, config, resolve(fileBase, extracted.filePath)).filter((v) => v.severity === "error")
    : []
  const needsPostEdit = isUiFile(extracted.filePath) || isMigrationPath(extracted.filePath)
  const postEdit = needsPostEdit ? postEditContent(shaped, normalized, (filePath) => readDisk(resolve(fileBase, filePath))) : null
  if (isUiFile(extracted.filePath) && postEdit?.filePath !== extracted.filePath) {
    const tool = String(envelope.toolName ?? shaped).slice(0, 80)
    auditUnevaluated(tool, extracted.filePath, T("hookUiUnevaluated", sanitizeRepoPath(extracted.filePath)))
  }
  const uiErrors = uiFloorGateFindings(root, extracted.filePath, postEdit?.filePath === extracted.filePath ? postEdit.text : null, config)
  const ddlErrors = destructiveDdlGateFindings(extracted.filePath, postEdit?.filePath === extracted.filePath ? postEdit.text : null, extracted.lineNos, config)
  const rawViolations = [...commentErrors, ...preToolExtraErrors(extracted.filePath, extracted.added)]
  const violations = [...locateViolations(rawViolations, extracted.lineNos), ...uiErrors, ...ddlErrors]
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
