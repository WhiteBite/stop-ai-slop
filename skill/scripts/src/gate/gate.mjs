import { dirname, resolve } from "node:path"
import { findHarnessRule, harnessRuleField } from "../runtime/harness-rules.mjs"
import { T, rt } from "../runtime/i18n.mjs"
import { detectCommentSlop, detectSecuritySlop, isCodePath, multisetDiffLines } from "../detect.mjs"
import { readDisk } from "../runtime/diskio.mjs"
import { genContext, isGeneratedFile } from "../generated.mjs"
import { applyRuleConfig, configOptions, loadConfig } from "../runtime/config.mjs"
import { gitToplevel, scanProfile, scanRel } from "../runtime/git.mjs"
import { recordBlock, recordPass } from "./spinner.mjs"
import { checkIntegrityFile } from "../integrity/checks.mjs"
import { checkRulesBackdoorFile, isSupplyChainTarget } from "../integrity/security.mjs"
import { dedupeFindings, sanitizeRepoPath, sanitizeLinesUntrusted, UNTRUSTED_BEGIN, UNTRUSTED_END } from "../runtime/report.mjs"
import { checkUiFile, isUiFile } from "../layers/ui/checks.mjs"
import { loadProjectDesignContext } from "../layers/ui/tokens.mjs"
import { UI_RULES } from "../layers/ui/rules.mjs"
import { checkDestructiveDdl, isMigrationPath } from "../layers/infra/destructive-ddl.mjs"

const ROOT_CACHE = new Map()
const CACHE_MAX = 512

function cacheSet(map, key, value) {
  if (map.size >= CACHE_MAX) map.delete(map.keys().next().value)
  map.set(key, value)
}

// root must come from the edited file, not cwd: the OpenCode host cwd is often another repo
function resolveConfigRoot(filePath) {
  const dir = dirname(resolve(filePath))
  if (ROOT_CACHE.has(dir)) return ROOT_CACHE.get(dir)
  const root = gitToplevel(dir)
  cacheSet(ROOT_CACHE, dir, root)
  return root
}

export function configFindings(root, filePath, lines, diffMode, config, diskPath = filePath) {
  const cfg = config === undefined ? (root === null ? null : loadConfig(root)) : config
  const profile = scanProfile(filePath)
  if (root === null) return applyRuleConfig(detectCommentSlop(lines, profile, diffMode, null, configOptions(cfg)), cfg)
  const disk = readDisk(diskPath)
  const rel = scanRel(root, resolve(diskPath))
  const text = typeof disk === "string" ? disk : lines.join("\n")
  const generated = isGeneratedFile(rel, text, genContext(root, cfg))
  const detected = generated ? detectSecuritySlop(lines, profile, diffMode, null) : detectCommentSlop(lines, profile, diffMode, null, { ...configOptions(cfg), filePath: rel })
  return applyRuleConfig(detected.map((f) => ({ rel, ...f })), cfg)
}

const UI_FLOOR_RULES = new Set(UI_RULES.filter((rule) => rule.tier === "floor").map((rule) => rule.id))

export function uiFloorGateFindings(root, filePath, text, config) {
  if (typeof text !== "string" || !isUiFile(filePath)) return []
  const cfg = config === undefined ? (root === null ? null : loadConfig(root)) : config
  const rel = root === null ? filePath.replaceAll("\\", "/") : scanRel(root, resolve(root, filePath))
  if (root !== null && isGeneratedFile(rel, text, genContext(root, cfg))) return []
  const projectCtx = root === null ? null : loadProjectDesignContext(root, cfg?.uiAllowTokens ?? [])
  const floor = checkUiFile(rel, text, { projectCtx }).filter((finding) => UI_FLOOR_RULES.has(finding.rule))
  return applyRuleConfig(floor, cfg).filter((finding) => finding.severity === "error")
}

// write-time-only friction surface: destructive DDL blocks the write unless justified in the same edit;
// findings already carry post-edit line numbers, so callers must not re-map them through locateViolations
export function destructiveDdlGateFindings(filePath, postText, lineNos, config) {
  if (!isMigrationPath(filePath)) return []
  if (typeof postText !== "string") return []
  if (!Array.isArray(lineNos) || lineNos.length === 0) return []
  if (config?.experimentalRules === false) return []
  return checkDestructiveDdl(filePath, postText, { onlyLines: new Set(lineNos) }).map((f) => ({ ...f, severity: "error" }))
}

function replaceOnce(text, oldString, newString, replaceAll = false) {
  if (oldString === "") return null
  if (replaceAll) return text.includes(oldString) ? text.split(oldString).join(newString) : null
  const index = text.indexOf(oldString)
  if (index === -1) return null
  return text.slice(0, index) + newString + text.slice(index + oldString.length)
}

export function postEditContent(tool, args, readFile = readDisk) {
  const filePath = typeof args.filePath === "string" ? args.filePath : null
  if (filePath === null) return null
  if (tool === "write") return typeof args.content === "string" ? { filePath, text: args.content } : null
  const disk = readFile(filePath)
  if (typeof disk !== "string") return null
  let text = disk.replaceAll("\r\n", "\n")
  if (tool === "edit") {
    if (typeof args.oldString !== "string" || typeof args.newString !== "string") return null
    text = replaceOnce(text, args.oldString.replaceAll("\r\n", "\n"), args.newString.replaceAll("\r\n", "\n"), args.replaceAll === true)
    return text === null ? null : { filePath, text }
  }
  if (!Array.isArray(args.edits)) return null
  for (const entry of args.edits) {
    if (typeof entry?.oldString !== "string" || typeof entry?.newString !== "string") return null
    text = replaceOnce(text, entry.oldString.replaceAll("\r\n", "\n"), entry.newString.replaceAll("\r\n", "\n"), entry.replaceAll === true)
    if (text === null) return null
  }
  return { filePath, text }
}

const countLines = (text) => text.replaceAll("\r\n", "\n").split("\n").length
function lineOf(haystack, needle) {
  const idx = haystack.indexOf(needle)
  if (idx === -1) return null
  let line = 1
  for (let i = 0; i < idx; i++) if (haystack[i] === "\n") line++
  return line
}
export function addedFromToolArgs(tool, args, opts) {
  const filePath = typeof args.filePath === "string" ? args.filePath : null
  const supply = filePath !== null && isSupplyChainTarget(filePath)
  if (filePath === null || (!isCodePath(filePath) && !supply)) return null
  const genExtra = { gitattr: null, cfgPaths: [], scanGenerated: opts?.includeGenerated === true }
  const diskPath = typeof opts?.pathBase === "string" ? resolve(opts.pathBase, filePath) : filePath
  if (!supply && opts?.keepGenerated !== true && isGeneratedFile(filePath, "", genExtra)) return null
  if (tool === "write") {
    if (typeof args.content !== "string" || (!supply && opts?.keepGenerated !== true && isGeneratedFile(filePath, args.content, genExtra))) return null
    const disk = readDisk(diskPath)
    return { filePath, ...multisetDiffLines(disk ?? "", args.content) }
  }
  if (tool === "edit") {
    if (typeof args.oldString !== "string" || typeof args.newString !== "string") return null
    const { added, lineNos } = multisetDiffLines(args.oldString, args.newString)
    const disk = readDisk(diskPath)
    const base = typeof disk === "string" ? lineOf(disk, args.oldString) : null
    return { filePath, added, lineNos: base === null ? null : lineNos.map((n) => n + base - 1) }
  }
  if (!Array.isArray(args.edits)) return null
  const added = []
  const lineNos = []
  const disk = readDisk(diskPath)
  let shift = 0
  let known = typeof disk === "string"
  for (const entry of args.edits) {
    if (typeof entry !== "object" || entry === null) return null
    if (typeof entry.oldString !== "string" || typeof entry.newString !== "string") return null
    const part = multisetDiffLines(entry.oldString, entry.newString)
    added.push(...part.added)
    const baseInDisk = known ? lineOf(disk, entry.oldString) : null
    if (baseInDisk === null) {
      known = false
      continue
    }
    for (const n of part.lineNos) lineNos.push(n + baseInDisk + shift - 1)
    shift += countLines(entry.newString) - countLines(entry.oldString)
  }
  return { filePath, added, lineNos: known && lineNos.length === added.length ? lineNos : null }
}
// findings are indexed against the added-lines array; restore real file positions when known
export function locateViolations(violations, lineNos) {
  if (lineNos === null || lineNos === undefined) return violations
  return violations.map((v) => ({ ...v, lineNo: lineNos[v.lineNo - 1] ?? v.lineNo }))
}
export function formatFindings(filePath, violations, prefix = "comment-gate") {
  violations = dedupeFindings(violations)
  const safePath = sanitizeRepoPath(filePath)
  const blocks = violations.map((v) => {
    const occurrence = v.occurrenceCount > 1 ? T("agentOccurrencesSuffix", v.occurrenceCount) : ""
    const at = (v.lineNo === null || v.lineNo === undefined ? safePath : `${safePath}:${v.lineNo}`) + occurrence
    const hr = findHarnessRule(v.rule)
    const instead = hr !== null ? harnessRuleField(hr, "instead") : (rt(v.rule, "instead") ?? "")
    const rawLines = Array.isArray(v.lines) ? v.lines : []
    // Snippet budget stays minimal: the rule id plus file:line carry the fix, the quote only helps locate.
    const snippet = sanitizeLinesUntrusted(rawLines.slice(0, 3), 60)
    const lines = [T("gateViolationHeader", prefix, v.rule, v.severity, at)]
    if (snippet !== "") lines.push(UNTRUSTED_BEGIN, `«${snippet}»`, UNTRUSTED_END)
    lines.push(T("gateInsteadLine", instead))
    if (hr !== null) {
      lines.push(T("gateDoNotLine", harnessRuleField(hr, "doNot")))
      lines.push(T("gateIfBlockedLine", harnessRuleField(hr, "ifBlocked")))
    }
    return lines.join("\n")
  })
  return `${blocks.join("\n\n")}\n${T("gatePolicyLine", T("gatePolicy"))}`
}
export const MUTATING_TOOLS = new Set(["edit", "write", "multiedit"])
const PRE_TOOL_READ_ONLY = /read|view|grep|search|glob|list|ls|bash|shell|exec|run|fetch|web|think|todo|plan/

export function shapeTool(tool, args) {
  let name = String(tool ?? "").toLowerCase()
  if (name === "write_file") name = "write"
  else if (name === "replace") name = "edit"
  if (name === "apply_patch") return "apply_patch"
  if (MUTATING_TOOLS.has(name)) return name
  if (PRE_TOOL_READ_ONLY.test(name)) return null
  const shapePath = args?.file_path ?? args?.filePath
  const shapePatch = [args?.command, args?.input, args?.patch, args?.text].find((v) => typeof v === "string")
  if (typeof shapePath === "string" && typeof args?.content === "string") return "write"
  if (
    typeof shapePath === "string" &&
    typeof (args?.old_string ?? args?.oldString ?? args?.old_str) === "string" &&
    typeof (args?.new_string ?? args?.newString ?? args?.new_str) === "string"
  )
    return "edit"
  if (typeof shapePath === "string" && Array.isArray(args?.edits)) return "multiedit"
  if (typeof shapePatch === "string" && shapePatch.includes("*** Begin Patch")) return "apply_patch"
  return null
}

export function normalizeToolArgs(args) {
  return {
    filePath: args?.file_path ?? args?.filePath,
    content: args?.content,
    oldString: args?.old_string ?? args?.oldString ?? args?.old_str,
    newString: args?.new_string ?? args?.newString ?? args?.new_str,
    ...(args?.replace_all === true || args?.replaceAll === true ? { replaceAll: true } : {}),
    edits: Array.isArray(args?.edits)
      ? args.edits.map((e) => ({
          oldString: e?.old_string ?? e?.oldString,
          newString: e?.new_string ?? e?.newString,
          ...(e?.replace_all === true || e?.replaceAll === true ? { replaceAll: true } : {}),
        }))
      : args?.edits,
  }
}

// writes to the enforcement surface are never legitimate agent edits; the shell denylist cannot see Write/Edit payloads
const PROTECTED_PATH_RE = /(?:^|\/)\.git\/|(?:^|\/)\.stop-ai-slop\/receipt\.json$|(?:^|\/)\.stop-ai-slop\.ya?ml$/i
export function protectedPathHit(filePath) {
  if (typeof filePath !== "string" || filePath === "") return false
  return PROTECTED_PATH_RE.test(filePath.replaceAll("\\", "/"))
}

export function preToolExtraErrors(filePath, added) {
  if (process.env.STOP_AI_SLOP_INTEGRITY === "1") {
    return checkIntegrityFile(filePath, added).filter((v) => v.severity === "error")
  }
  return checkRulesBackdoorFile(filePath, added)
}

export function evaluateEdit(tool, args, opts) {
  const raw = args ?? {}
  const filePathArg = typeof raw.filePath === "string" ? raw.filePath : typeof raw.file_path === "string" ? raw.file_path : null
  const shaped = typeof tool === "string" ? shapeTool(tool, raw) : null
  if (shaped === null) {
    const reason = isReadOnlyToolName(tool) ? "not-shape" : "unknown-tool"
    return { tool, evaluated: false, blocked: false, reason, filePath: filePathArg, addedCount: 0, violations: [], message: null }
  }
  if (shaped === "apply_patch") {
    const text = [raw.command, raw.input, raw.patch, raw.text].find((v) => typeof v === "string")
    const deltas = typeof text === "string" ? extractPatchDeltas(text) : []
    if (deltas.length === 0) {
      const parseFailed = typeof text !== "string" || patchParseFailed(text, deltas)
      const reason = parseFailed ? "patch-unparsed" : "no-target"
      return { tool: shaped, evaluated: false, blocked: false, reason, filePath: null, addedCount: 0, violations: [], message: null }
    }
    const groups = []
    const completeFiles = typeof text === "string"
      ? extractCompletePatchFiles(text, (filePath) => {
          const base = typeof opts?.root === "string" ? opts.root : resolveConfigRoot(filePath)
          return readDisk(base === null ? filePath : resolve(base, filePath))
        }, (filePath) => isUiFile(filePath) || isMigrationPath(filePath))
      : new Map()
    let addedCount = 0
    const unevaluatedFiles = []
    const protectedDelta = deltas.find(({ filePath }) => protectedPathHit(filePath))
    if (protectedDelta !== undefined) {
      const message = `slop-gate: writes to the enforcement surface are denied: ${protectedDelta.filePath}`
      return { tool: shaped, evaluated: true, blocked: true, reason: null, filePath: protectedDelta.filePath, addedCount: 0, violations: [], message }
    }
    for (const { filePath, added } of deltas) {
      addedCount += added.length
      const root = typeof opts?.root === "string" ? opts.root : resolveConfigRoot(filePath)
      const commentErrors = isCodePath(filePath) ? configFindings(root, filePath, added, true).filter((v) => v.severity === "error") : []
      if (isUiFile(filePath) && !completeFiles.has(filePath)) unevaluatedFiles.push(filePath)
      const uiErrors = uiFloorGateFindings(root, filePath, completeFiles.get(filePath))
      // pre-existing migration updates stay unevaluated: V4A deltas lack line numbers
      const ddlErrors = destructiveDdlGateFindings(
        filePath,
        typeof readDisk(root === null ? filePath : resolve(root, filePath)) === "string" ? null : completeFiles.get(filePath),
        completeFiles.has(filePath) ? completeFiles.get(filePath).split("\n").map((_, i) => i + 1) : null,
        root === null ? null : loadConfig(root),
      )
      const violations = [...commentErrors, ...preToolExtraErrors(filePath, added), ...uiErrors, ...ddlErrors]
      if (violations.length > 0) {
        const breaker = recordBlock(filePath, violations.map((v) => v.rule), { root, disabled: opts?.disableBreaker })
        groups.push({ filePath, violations: violations.map((v) => uiErrors.includes(v) ? v : { ...v, lineNo: null }), banner: breaker.tripped ? breaker.banner : "" })
      } else {
        recordPass(filePath, { root, disabled: opts?.disableBreaker })
      }
    }
    const merged = groups.flatMap((g) => g.violations)
    const result = {
      tool: shaped,
      evaluated: true,
      blocked: merged.length > 0,
      reason: null,
      filePath: deltas[0].filePath,
      addedCount,
      violations: merged,
      message: null,
      ...(unevaluatedFiles.length > 0 ? { unevaluatedFiles } : {}),
    }
    if (merged.length > 0) {
      result.message = groups.map((g) => formatFindings(g.filePath, g.violations) + (g.banner ? "\n" + g.banner : "")).join("\n")
    }
    return result
  }
  const root = typeof opts?.root === "string" ? opts.root : filePathArg === null ? null : resolveConfigRoot(filePathArg)
  const normalized = normalizeToolArgs(raw)
  const protectedTarget = typeof normalized.filePath === "string" ? normalized.filePath : filePathArg
  if (protectedPathHit(protectedTarget)) {
    const message = `slop-gate: writes to the enforcement surface are denied: ${protectedTarget}`
    return { tool: shaped, evaluated: true, blocked: true, reason: null, filePath: protectedTarget, addedCount: 0, violations: [], message }
  }
  const extracted = addedFromToolArgs(shaped, normalized, root === null ? opts : { ...opts, keepGenerated: true })
  if (extracted === null) {
    const reason = filePathArg !== null && !isCodePath(filePathArg) && !isSupplyChainTarget(filePathArg) ? "no-target" : "unparsed"
    return { tool: shaped, evaluated: false, blocked: false, reason, filePath: filePathArg, addedCount: 0, violations: [], message: null }
  }
  const commentErrors = isCodePath(extracted.filePath)
    ? configFindings(root, extracted.filePath, extracted.added, true).filter((v) => v.severity === "error")
    : []
  const needsPostEdit = isUiFile(extracted.filePath) || isMigrationPath(extracted.filePath)
  const postEdit = needsPostEdit ? postEditContent(shaped, normalized, (filePath) => readDisk(root === null ? filePath : resolve(root, filePath))) : null
  const unevaluatedFiles = isUiFile(extracted.filePath) && postEdit?.filePath !== extracted.filePath ? [extracted.filePath] : []
  const uiErrors = uiFloorGateFindings(root, extracted.filePath, postEdit?.filePath === extracted.filePath ? postEdit.text : null)
  const ddlErrors = destructiveDdlGateFindings(
    extracted.filePath,
    postEdit?.filePath === extracted.filePath ? postEdit.text : null,
    extracted.lineNos,
    root === null ? null : loadConfig(root),
  )
  const violations = [
    ...locateViolations([...commentErrors, ...preToolExtraErrors(extracted.filePath, extracted.added)], extracted.lineNos),
    ...uiErrors,
    ...ddlErrors,
  ]
  const result = {
    tool: shaped,
    evaluated: true,
    blocked: violations.length > 0,
    reason: null,
    filePath: extracted.filePath,
    addedCount: extracted.added.length,
    violations,
    message: null,
    ...(unevaluatedFiles.length > 0 ? { unevaluatedFiles } : {}),
  }
  if (violations.length > 0) {
    const breaker = recordBlock(extracted.filePath, violations.map((v) => v.rule), { root, disabled: opts?.disableBreaker })
    result.message = formatFindings(extracted.filePath, violations) + (breaker.tripped ? "\n" + breaker.banner : "")
  } else {
    recordPass(extracted.filePath, { root, disabled: opts?.disableBreaker })
  }
  return result
}
// Reconstruction mirrors OpenAI applyDiff so the gate scans the file the host actually writes.
function parsePatchOperations(patchText) {
  const operations = []
  let current = null
  for (const line of patchText.split(/\r?\n/)) {
    if (line.startsWith("*** Add File: ")) {
      current = { kind: "add", path: line.slice(14).trim(), lines: [], invalid: false }
      operations.push(current)
    } else if (line.startsWith("*** Update File: ")) {
      current = { kind: "update", path: line.slice(17).trim(), moveTo: null, lines: [], invalid: false }
      operations.push(current)
    } else if (line.startsWith("*** Move to: ")) {
      if (current?.kind === "update" && current.lines.length === 0 && current.moveTo === null) current.moveTo = line.slice(13).trim()
      else if (current !== null) current.invalid = true
    } else if (line.startsWith("*** Delete File: ") || line.startsWith("*** End Patch")) {
      current = null
    } else if (current !== null) {
      current.lines.push(line)
    }
  }
  return operations
}

function normalizedV4aLines(lines) {
  return lines.filter((line, index) => !(index === lines.length - 1 && line === ""))
}

function completeAddFile(lines) {
  const normalized = normalizedV4aLines(lines)
  if (normalized.some((line) => !line.startsWith("+"))) return null
  return normalized.map((line) => line.slice(1)).join("\n")
}

function v4aBoundary(line) {
  return line.startsWith("*** End Patch") || line.startsWith("*** Update File: ") || line.startsWith("*** Delete File: ") || line.startsWith("*** Add File: ") || line === "*** End of File"
}

function readV4aSection(lines, startIndex) {
  const context = []
  const chunks = []
  let delLines = []
  let insLines = []
  let mode = "keep"
  let index = startIndex
  const firstIndex = startIndex
  const flush = () => {
    if (insLines.length === 0 && delLines.length === 0) return
    chunks.push({ origIndex: context.length - delLines.length, delLines, insLines })
    delLines = []
    insLines = []
  }
  while (index < lines.length) {
    const raw = lines[index]
    if (raw.startsWith("@@") || v4aBoundary(raw) || raw === "***") break
    if (raw.startsWith("***")) throw new Error("invalid patch line")
    index++
    const prefixed = raw === "" ? " " : raw
    const marker = prefixed[0]
    if (marker !== "+" && marker !== "-" && marker !== " ") throw new Error("invalid patch line")
    const line = prefixed.slice(1)
    const lastMode = mode
    mode = marker === "+" ? "add" : marker === "-" ? "delete" : "keep"
    if (mode === "keep" && lastMode !== "keep") flush()
    if (mode === "delete") {
      delLines.push(line)
      context.push(line)
    } else if (mode === "add") {
      insLines.push(line)
    } else {
      context.push(line)
    }
  }
  flush()
  if (lines[index] === "*** End of File") {
    index++
    return { context, chunks, endIndex: index, eof: true }
  }
  if (index === firstIndex) throw new Error("empty patch section")
  return { context, chunks, endIndex: index, eof: false }
}

function contextMatches(lines, context, index, mapLine) {
  if (index < 0 || index + context.length > lines.length) return false
  for (let i = 0; i < context.length; i++) if (mapLine(lines[index + i]) !== mapLine(context[i])) return false
  return true
}

function findV4aContext(lines, context, start) {
  if (context.length === 0) return Math.min(start, lines.length)
  const passes = [(line) => line, (line) => line.trimEnd(), (line) => line.trim()]
  for (const mapLine of passes) {
    for (let index = start; index + context.length <= lines.length; index++) {
      if (contextMatches(lines, context, index, mapLine)) return index
    }
  }
  return null
}

function locateV4aContext(lines, context, start, eof) {
  if (!eof) return findV4aContext(lines, context, start)
  const searchLines = lines.length > 1 && lines[lines.length - 1] === "" ? lines.slice(0, -1) : lines
  const endMatch = findV4aContext(searchLines, context, Math.max(0, searchLines.length - context.length))
  return endMatch ?? findV4aContext(searchLines, context, Math.min(start, searchLines.length))
}

function advanceV4aAnchor(lines, anchor, cursor, requireMatch, forceForwardSearch) {
  let found = false
  if (!forceForwardSearch && lines.slice(0, cursor).includes(anchor)) found = true
  else {
    for (let index = cursor; index < lines.length; index++) {
      if (lines[index] !== anchor) continue
      cursor = index + 1
      found = true
      break
    }
  }
  if (!found) {
    if (!forceForwardSearch && lines.slice(0, cursor).some((line) => line.trim() === anchor.trim())) found = true
    else {
      for (let index = cursor; index < lines.length; index++) {
        if (lines[index].trim() !== anchor.trim()) continue
        cursor = index + 1
        found = true
        break
      }
    }
  }
  return !found && requireMatch ? null : cursor
}

function applyV4aChunks(input, chunks, lineEnding) {
  const original = input.split("\n")
  const output = []
  let originalIndex = 0
  for (const chunk of chunks) {
    if (chunk.origIndex > original.length || originalIndex > chunk.origIndex) return null
    output.push(...original.slice(originalIndex, chunk.origIndex), ...chunk.insLines)
    originalIndex = chunk.origIndex + chunk.delLines.length
  }
  output.push(...original.slice(originalIndex))
  return output.join(lineEnding)
}

function v4aLineEnding(input) {
  let hasNewline = false
  for (let index = 0; index < input.length; index++) {
    if (input[index] !== "\n") continue
    hasNewline = true
    if (index === 0 || input[index - 1] !== "\r") return "\n"
  }
  return hasNewline ? "\r\n" : "\n"
}

function applyV4aUpdate(input, rawDiffLines) {
  try {
    const lineEnding = v4aLineEnding(input)
    const normalized = lineEnding === "\r\n" ? input.replaceAll("\r\n", "\n") : input
    const inputLines = normalized.split("\n")
    const lines = [...normalizedV4aLines(rawDiffLines), "*** End Patch"]
    const chunks = []
    let index = 0
    let cursor = 0
    while (index < lines.length && !v4aBoundary(lines[index])) {
      let anchorCount = 0
      const anchors = []
      for (;;) {
        const line = lines[index]
        if (line === "@@") {
          anchorCount++
          index++
        } else if (typeof line === "string" && line.startsWith("@@ ")) {
          anchorCount++
          index++
          const anchor = line.slice(3)
          if (anchor.trim() !== "") anchors.push(anchor)
        } else {
          break
        }
      }
      if (anchorCount === 0 && cursor !== 0) return null
      const requireAnchorMatch = anchorCount > 1
      for (const [anchorIndex, anchor] of anchors.entries()) {
        cursor = advanceV4aAnchor(inputLines, anchor, cursor, requireAnchorMatch, anchorIndex > 0)
        if (cursor === null) return null
      }
      const section = readV4aSection(lines, index)
      const found = locateV4aContext(inputLines, section.context, cursor, section.eof)
      if (found === null) return null
      for (const chunk of section.chunks) chunks.push({ ...chunk, origIndex: chunk.origIndex + found })
      cursor = found + section.context.length
      index = section.endIndex
    }
    if (!lines[index]?.startsWith("*** End Patch")) return null
    return applyV4aChunks(normalized, chunks, lineEnding)
  } catch {
    return null
  }
}

export function extractCompletePatchFiles(patchText, readFile = readDisk, includeFile = () => true) {
  const files = new Map()
  const poisoned = new Set()
  const store = (filePath, text) => {
    if (filePath === "" || text === null) return
    if (files.has(filePath)) {
      files.delete(filePath)
      poisoned.add(filePath)
      return
    }
    if (!poisoned.has(filePath)) files.set(filePath, text)
  }
  for (const operation of parsePatchOperations(patchText)) {
    if (operation.invalid) continue
    const target = operation.kind === "add" ? operation.path : operation.moveTo ?? operation.path
    if (!includeFile(target)) continue
    if (operation.kind === "add") {
      store(operation.path, completeAddFile(operation.lines))
      continue
    }
    let input
    try { input = readFile(operation.path) } catch { input = null }
    if (typeof input !== "string") continue
    store(target, applyV4aUpdate(input, operation.lines))
  }
  return files
}

export function extractPatchDeltas(patchText) {
  const byFile = new Map()
  let currentFile = null
  for (const line of patchText.split(/\r?\n/)) {
    if (line.startsWith("*** Add File: ")) currentFile = line.slice(14).trim()
    else if (line.startsWith("*** Update File: ")) currentFile = line.slice(17).trim()
    else if (line.startsWith("*** Move to: ")) currentFile = line.slice(13).trim()
    else if (line.startsWith("*** Delete File: ")) currentFile = null
    else if (line.startsWith("*** ")) continue
    else if (currentFile !== null && line.startsWith("+")) {
      const list = byFile.get(currentFile) ?? []
      list.push(line.slice(1))
      byFile.set(currentFile, list)
    }
  }
  const out = []
  for (const [filePath, added] of byFile) {
    if (filePath === "" || added.length === 0 || (!isCodePath(filePath) && !isSupplyChainTarget(filePath))) continue
    out.push({ filePath, added })
  }
  return out
}

// Zero deltas are absence only when the payload is a well-formed patch with no code additions;
// missing directives or a truncated body mean the parser never saw the edit, which is not absence.
export function patchParseFailed(text, deltas) {
  if (deltas.length > 0) return false
  if (!text.includes("*** Begin Patch")) return true
  let sawDirective = false
  let sawContent = false
  let sawEnd = false
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("*** Add File: ") || line.startsWith("*** Update File: ") || line.startsWith("*** Delete File: ")) sawDirective = true
    else if (line.startsWith("*** End Patch")) sawEnd = true
    else if (line.startsWith("+")) sawContent = true
  }
  if (!sawDirective) return true
  return !sawContent && !sawEnd
}

// Null shape is absence only for read-only names; anything else may be a mutating tool we do not know.
export function isReadOnlyToolName(tool) {
  const name = String(tool ?? "").toLowerCase()
  return name === "" || PRE_TOOL_READ_ONLY.test(name)
}
