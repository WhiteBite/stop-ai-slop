import { matchPairText, matchParenText, sanitizeGoLines, splitGoStmts } from "./go-log-continue.mjs"

// console.*, process.std*.write, slf4j-style log/logger names, System.out/err.print*, bare println, printStackTrace
export const CF_LOG_CALL_RE =
  /^(?:console\.(?:log|debug|info|warn|error|trace)|process\.std(?:out|err)\.write|(?:log|logger|LOG|LOGGER)\.(?:trace|debug|info|warn|warning|error)|System\.(?:out|err)\.print(?:ln|f)?|println|[A-Za-z_$][\w$]*\.printStackTrace)\s*\(/

// logging module, the conventional logger/log getLogger names, print, sys.std*.write, traceback.print_exc
export const PY_LOG_CALL_RE =
  /^(?:(?:logging|logger|log)\.(?:trace|debug|info|warn|warning|error|exception|critical|fatal)|print|sys\.std(?:out|err)\.write|traceback\.print_exc)\s*\(/

const matchBraceText = (text, open) => matchPairText(text, open, "{", "}")

function skipWs(text, pos) {
  let p = pos
  while (p < text.length && /\s/.test(text[p])) p++
  return p
}

// a statement counts as log-only when nothing but whitespace or one trailing semicolon follows the call
export function logCallOnly(stmt, callRe) {
  const t = stmt.trim()
  const m = callRe.exec(t)
  if (m === null) return false
  const open = m[0].length - 1
  const close = matchParenText(t, open)
  if (close === -1) return false
  const tail = t.slice(close + 1).trim()
  return tail === "" || tail === ";"
}

export function bodyIsOnlyLogs(body, callRe) {
  const stmts = splitGoStmts(body)
  if (stmts.length === 0) return false
  return stmts.every((stmt) => logCallOnly(stmt, callRe))
}

// structural .catch() callback parse: pointfree console refs and transparent functions analyzable, opaque refs excluded
export function parsePromiseCatchInner(inner) {
  if (/^\s*console\.(?:log|debug|info|warn|error|trace)\s*$/.test(inner)) return { type: "pointfree-log" }
  const fn = /^\s*(?:async\s+)?function(?:\s+[A-Za-z_$][\w$]*)?\s*\([^()]*\)\s*/.exec(inner)
  if (fn !== null) {
    const rest = inner.slice(fn[0].length).trim()
    if (!rest.startsWith("{")) return null
    const bodyClose = matchBraceText(rest, 0)
    if (bodyClose === -1 || rest.slice(bodyClose + 1).trim() !== "") return null
    return { type: "function-block", body: rest.slice(1, bodyClose) }
  }
  const arrow = /^\s*(?:async\s+)?(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*=>/.exec(inner)
  if (arrow === null) return null
  const rest = inner.slice(arrow[0].length).trim()
  if (rest.startsWith("{")) {
    const bodyClose = matchBraceText(rest, 0)
    if (bodyClose === -1) return null
    if (rest.slice(bodyClose + 1).trim() !== "") return null
    return { type: "arrow-block", body: rest.slice(1, bodyClose) }
  }
  return { type: "arrow-expr", expr: rest }
}

function promiseStrictlyLogs(parsed) {
  if (parsed === null) return false
  if (parsed.type === "pointfree-log") return true
  if (parsed.type === "arrow-block" || parsed.type === "function-block") return bodyIsOnlyLogs(parsed.body, CF_LOG_CALL_RE)
  return logCallOnly(parsed.expr, CF_LOG_CALL_RE)
}

// enumeration of cfamily catches: block catches carry the sanitized body, .catch() promises the callback inner
export function scanCfamilyCatches(lines, stringMark = null) {
  const san = sanitizeGoLines(lines, stringMark)
  const text = san.join("\n")
  const lineStarts = [0]
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") lineStarts.push(i + 1)
  }
  const lineOf = (offset) => {
    let lo = 0
    let hi = lineStarts.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (lineStarts[mid] <= offset) lo = mid
      else hi = mid - 1
    }
    return lo
  }
  const colOf = (offset, line) => offset - lineStarts[line]
  const catches = []
  const pushCatch = (openOffset, closeOffset, block, promiseInner) => {
    const openIdx = lineOf(openOffset)
    const closeIdx = lineOf(closeOffset)
    catches.push({
      openIdx,
      closeIdx,
      startCol: colOf(openOffset, openIdx),
      endCol: colOf(closeOffset, closeIdx),
      block,
      promiseInner,
    })
  }
  const re = /\bcatch\b/g
  let m
  while ((m = re.exec(text)) !== null) {
    if (text[m.index - 1] === ".") {
      let pos = skipWs(text, m.index + 5)
      if (text[pos] !== "(") continue
      const closeParen = matchParenText(text, pos)
      if (closeParen === -1) continue
      pushCatch(m.index, closeParen, null, text.slice(pos + 1, closeParen))
      continue
    }
    let pos = skipWs(text, m.index + 5)
    if (text[pos] === "(") {
      const paramsEnd = matchParenText(text, pos)
      if (paramsEnd === -1) continue
      pos = skipWs(text, paramsEnd + 1)
    }
    if (text[pos] !== "{") continue
    const close = matchBraceText(text, pos)
    if (close === -1) continue
    pushCatch(m.index, close, text.slice(pos + 1, close), null)
  }
  const rankOnLine = (items, key, colKey, rankKey, countKey) => {
    const groups = new Map()
    for (const item of items) {
      const line = item[key]
      if (!groups.has(line)) groups.set(line, [])
      groups.get(line).push(item)
    }
    for (const group of groups.values()) {
      group.sort((a, b) => a[colKey] - b[colKey]).forEach((item, index) => {
        item[rankKey] = index
        item[countKey] = group.length
      })
    }
  }
  rankOnLine(catches, "openIdx", "startCol", "startRankOnLine", "startCountOnLine")
  rankOnLine(catches, "closeIdx", "endCol", "endRankOnLine", "endCountOnLine")
  return catches
}

// statements of a python except body: inline after the colon or the indented block, comments already cut by bareAt
export function extractPyExceptStmts(lines, kinds, bareAt, i) {
  const bare = bareAt(i)
  const m = /^(\s*)except\b[^:]*:(.*)$/.exec(bare)
  if (m === null) return null
  const exceptIndent = m[1].length
  const rest = m[2]
  let lastBody = i
  if (rest.trim() !== "") {
    return { stmts: splitGoStmts(rest), lastBody }
  }
  const bodyParts = []
  for (let j = i + 1; j < lines.length; j++) {
    if (kinds[j] === "code") {
      const indent = (lines[j].match(/^\s*/) ?? [""])[0].length
      if (lines[j].trim() !== "" && indent <= exceptIndent) break
      if (lines[j].trim() !== "") {
        bodyParts.push(bareAt(j))
        lastBody = j
      }
    }
  }
  return { stmts: splitGoStmts(bodyParts.join("\n")), lastBody }
}

export function analyzeCfamilyCatchOnlyLogs(lines, isDocumented) {
  const hits = new Map()
  for (const c of scanCfamilyCatches(lines)) {
    const strict =
      c.block !== null ? bodyIsOnlyLogs(c.block, CF_LOG_CALL_RE) : promiseStrictlyLogs(parsePromiseCatchInner(c.promiseInner))
    if (!strict) continue
    if (isDocumented(c.openIdx, c.closeIdx, c)) continue
    if (hits.has(c.openIdx)) continue
    hits.set(
      c.openIdx,
      c.block !== null
        ? "catch block only logs the exception without propagation or recovery"
        : "promise .catch callback only logs the rejection",
    )
  }
  return hits
}

export function analyzePyCatchOnlyLogs(lines, kinds, bareAt, isDocumented) {
  const hits = new Map()
  for (let i = 0; i < lines.length; i++) {
    if (kinds[i] !== "code") continue
    const extracted = extractPyExceptStmts(lines, kinds, bareAt, i)
    if (extracted === null) continue
    if (extracted.stmts.length === 0) continue
    if (!extracted.stmts.every((stmt) => logCallOnly(stmt, PY_LOG_CALL_RE))) continue
    if (isDocumented(i, extracted.lastBody)) continue
    hits.set(i, "except handler only logs the exception without propagation or recovery")
  }
  return hits
}
