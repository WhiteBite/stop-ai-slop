import { splitGoStmts } from "./go-log-continue.mjs"
import {
  CF_LOG_CALL_RE,
  PY_LOG_CALL_RE,
  extractPyExceptStmts,
  logCallOnly,
  parsePromiseCatchInner,
  scanCfamilyCatches,
} from "./catch-only-log.mjs"

// bare return / return of a null-ish literal / loop control: abandons the error without a computed fallback
const CF_TRIVIAL_EXIT_RE = /^(?:return(?:\s+(?:null|undefined|void\s+0|true|false))?|continue|break)\s*;?$/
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
  if (parsed.type === "arrow-block") return classifyCfamilyBody(parsed.body)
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
    handlers.push({ openIdx: c.openIdx, closeIdx: c.closeIdx, kind })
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
  const census = handlers.filter((h) => !isDocumented(h.openIdx, h.closeIdx))
  if (census.length < UNIFORM_HOLLOW_MIN_HANDLERS) return null
  const hollow = census.filter((h) => h.kind === "empty" || h.kind === "log")
  if (hollow.length !== census.length) return null
  const first = census[0]
  return { line: first.openIdx, total: census.length, kinds: census.map((h) => h.kind) }
}
