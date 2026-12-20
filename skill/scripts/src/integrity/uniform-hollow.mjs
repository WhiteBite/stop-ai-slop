import { splitGoStmts } from "./go-log-continue.mjs"
import { cutInlineComment, stripQuotedLiterals } from "../runtime/classify.mjs"
import { goLogBlockDocumented } from "./justification.mjs"
import {
  CF_LOG_CALL_RE,
  PY_LOG_CALL_RE,
  extractPyExceptStmts,
  logCallOnly,
  parsePromiseCatchInner,
  scanCfamilyCatches,
} from "./catch-only-log.mjs"

// bare return / null-ish literal / loop control abandons the error; boolean literals are non-trivial because `return false` in a catch is the boolean-validator contract (jjwt idiom), mirroring python where `return False` was never trivial
const CF_TRIVIAL_EXIT_RE = /^(?:return(?:\s+(?:null|undefined|void\s+0))?|continue|break)\s*;?$/
const CF_NOOP_RE = /^;*$/

// pure trivial exits without a log stay out of hollow scope: `catch { return null }` is the fallback tryParse idiom
function classifyCfamilyBody(body) {
  const stmts = splitGoStmts(body)
    .map((s) => s.trim())
    .filter((s) => s !== "" && !CF_NOOP_RE.test(s))
  if (stmts.length === 0) return "empty"
  let sawLog = false
  for (const stmt of stmts) {
    if (logCallOnly(stmt, CF_LOG_CALL_RE)) {
      sawLog = true
      continue
    }
    if (CF_TRIVIAL_EXIT_RE.test(stmt)) continue
    return "proper"
  }
  return sawLog ? "log" : "proper"
}

function classifyPromiseInner(inner) {
  const parsed = parsePromiseCatchInner(inner)
  if (parsed === null) {
    // an arrow expression too short to parse structurally is still classifiable when trivially empty
    return /^\s*(?:async\s+)?(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*=>\s*$/.test(inner) ? "empty" : null
  }
  if (parsed.type === "pointfree-log") return "log"
  if (parsed.type === "arrow-block" || parsed.type === "function-block") return classifyCfamilyBody(parsed.body)
  if (parsed.expr === "") return "empty"
  if (logCallOnly(parsed.expr, CF_LOG_CALL_RE)) return "log"
  return "proper"
}

// literal-marked scan keeps strings visible so `.catch(() => "")` fallback is proper, not empty (gradio census FP)
export function enumerateCfamilyHandlers(lines) {
  const handlers = []
  for (const c of scanCfamilyCatches(lines, "0")) {
    const kind = c.block !== null ? classifyCfamilyBody(c.block) : classifyPromiseInner(c.promiseInner)
    if (kind === null) continue
    handlers.push({ ...c, kind })
  }
  return handlers
}

const PY_TRIVIAL_EXIT_RE = /^(?:return(?:\s+None)?|continue|break)\s*$/
const PY_NOOP_RE = /^(?:pass|\.\.\.)\s*$/

function classifyPyStmts(stmts) {
  const significant = stmts.map((s) => s.trim()).filter((s) => s !== "" && !PY_NOOP_RE.test(s))
  if (significant.length === 0) return "empty"
  let sawLog = false
  for (const stmt of significant) {
    if (logCallOnly(stmt, PY_LOG_CALL_RE)) {
      sawLog = true
      continue
    }
    if (PY_TRIVIAL_EXIT_RE.test(stmt)) continue
    return "proper"
  }
  return sawLog ? "log" : "proper"
}

export function enumeratePyHandlers(lines, kinds, bareAt) {
  const handlers = []
  for (let i = 0; i < lines.length; i++) {
    if (kinds[i] !== "code") continue
    const extracted = extractPyExceptStmts(lines, kinds, bareAt, i)
    if (extracted === null) continue
    handlers.push({ openIdx: i, closeIdx: extracted.lastBody, kind: classifyPyStmts(extracted.stmts) })
  }
  return handlers
}

export const UNIFORM_HOLLOW_MIN_HANDLERS = 3

// documented handlers drop out of both counts: a concrete justification evidences deliberation for that handler only
export function uniformHollowHit(handlers, isDocumented) {
  const census = handlers.filter((h) => !isDocumented(h.openIdx, h.closeIdx, h))
  if (census.length < UNIFORM_HOLLOW_MIN_HANDLERS) return null
  const hollow = census.filter((h) => h.kind === "empty" || h.kind === "log")
  if (hollow.length !== census.length) return null
  const first = census[0]
  return { line: first.openIdx, total: handlers.length, undocumented: census.length, kinds: census.map((h) => h.kind), census }
}

export function uniformHollowState(scanLines, cfamilyFile, classify, profile) {
  const scanKinds = scanLines.map((raw) => classify(raw))
  const scanBareAt = (j) => (scanKinds[j] === "code" ? cutInlineComment(stripQuotedLiterals(scanLines[j]), profile) : "")
  const scanJustificationAt = (openIdx, closeIdx, span = null) =>
    goLogBlockDocumented(scanLines, scanKinds, openIdx, closeIdx, profile, span)
  const handlers = cfamilyFile
    ? enumerateCfamilyHandlers(scanLines)
    : enumeratePyHandlers(scanLines, scanKinds, scanBareAt)
  return uniformHollowHit(handlers, scanJustificationAt)
}

// diff aggregate findings are transition-gated: additions anchor at added handlers, deletion-created ones at survivors
export function uniformHollowDiffState(postHit, preHit, preImageKnown, allowedLines) {
  const transition = postHit !== null && preImageKnown && preHit === null
  const mayEmit = postHit !== null && (allowedLines === null || transition)
  let anchorIdx = postHit?.line ?? null
  if (transition && allowedLines !== null) {
    let addedAnchor = null
    outerAnchor: for (const handler of postHit.census) {
      for (let j = handler.openIdx; j <= handler.closeIdx; j++) {
        if (allowedLines.has(j + 1)) {
          addedAnchor = j
          break outerAnchor
        }
      }
    }
    anchorIdx = addedAnchor ?? postHit.line
  }
  return { transition, mayEmit, anchorIdx }
}

// zero-length hunk sides use the preceding line number as their insertion point in unified diff coordinates
const hunkBase = (start, length) => (length === 0 ? Math.max(0, start) : Math.max(1, start) - 1)

// diskless fallback image keeps diff line positions and blanks regions the unified diff does not disclose
export function uniformHunkImageLines(entry, side) {
  if (!Array.isArray(entry?.hunks) || entry.hunks.length === 0) return null
  const startKey = side === "old" ? "oldStart" : "newStart"
  const linesKey = side === "old" ? "oldLines" : "newLines"
  let size = 0
  let previousEnd = 0
  for (const hunk of entry.hunks) {
    const start = hunkBase(hunk[startKey], hunk[linesKey].length)
    if (start < previousEnd) return null
    previousEnd = start + hunk[linesKey].length
    size = Math.max(size, previousEnd)
  }
  const out = Array(size).fill("")
  for (const hunk of entry.hunks) {
    const at = hunkBase(hunk[startKey], hunk[linesKey].length)
    hunk[linesKey].forEach((text, index) => {
      out[at + index] = text
    })
  }
  return out
}

// reverse-applies unified hunks to the post-image; unchanged gaps come from the post-image by position
export function uniformPreimageLines(entry, postLines) {
  if (entry?.isNew) return []
  if (!Array.isArray(entry?.hunks) || entry.hunks.length === 0) return null
  const out = []
  let oldPos = 0
  let newPos = 0
  for (const hunk of entry.hunks) {
    const oldBase = hunkBase(hunk.oldStart, hunk.oldLines.length)
    const newBase = hunkBase(hunk.newStart, hunk.newLines.length)
    const unchangedOld = oldBase - oldPos
    const unchangedNew = newBase - newPos
    if (unchangedOld < 0 || unchangedOld !== unchangedNew) return null
    const unchanged = postLines.slice(newPos, newPos + unchangedOld)
    if (unchanged.length !== unchangedOld) return null
    out.push(...unchanged, ...hunk.oldLines)
    oldPos = oldBase + hunk.oldLines.length
    newPos = newBase + hunk.newLines.length
  }
  out.push(...postLines.slice(newPos))
  return out
}
