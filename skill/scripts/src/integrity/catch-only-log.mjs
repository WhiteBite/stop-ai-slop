import { matchPairText, matchParenText, sanitizeGoLines, splitGoStmts } from "./go-log-continue.mjs"

// console.*, process.std*.write, slf4j-style log/logger names, System.out/err.print*, bare println, printStackTrace
const CF_LOG_CALL_RE =
  /^(?:console\.(?:log|debug|info|warn|error|trace)|process\.std(?:out|err)\.write|(?:log|logger|LOG|LOGGER)\.(?:trace|debug|info|warn|warning|error)|System\.(?:out|err)\.print(?:ln|f)?|println|[A-Za-z_$][\w$]*\.printStackTrace)\s*\(/

// logging module, the conventional logger/log getLogger names, print, sys.std*.write, traceback.print_exc
const PY_LOG_CALL_RE =
  /^(?:(?:logging|logger|log)\.(?:trace|debug|info|warn|warning|error|exception|critical|fatal)|print|sys\.std(?:out|err)\.write|traceback\.print_exc)\s*\(/

const matchBraceText = (text, open) => matchPairText(text, open, "{", "}")

function skipWs(text, pos) {
  let p = pos
  while (p < text.length && /\s/.test(text[p])) p++
  return p
}

// a statement counts as log-only when nothing but whitespace or one trailing semicolon follows the call
function logCallOnly(stmt, callRe) {
  const t = stmt.trim()
  const m = callRe.exec(t)
  if (m === null) return false
  const open = m[0].length - 1
  const close = matchParenText(t, open)
  if (close === -1) return false
  const tail = t.slice(close + 1).trim()
  return tail === "" || tail === ";"
}

function bodyIsOnlyLogs(body, callRe) {
  const stmts = splitGoStmts(body)
  if (stmts.length === 0) return false
  return stmts.every((stmt) => logCallOnly(stmt, callRe))
}

function analyzePromiseCatch(text, catchPos) {
  let pos = skipWs(text, catchPos + 5)
  if (text[pos] !== "(") return null
  const closeParen = matchParenText(text, pos)
  if (closeParen === -1) return null
  const inner = text.slice(pos + 1, closeParen)
  // pointfree transparent ref: .catch(console.log) can only log; opaque refs like handleErr stay excluded
  if (/^\s*console\.(?:log|debug|info|warn|error|trace)\s*$/.test(inner)) return { end: closeParen }
  const arrow = /^\s*(?:async\s+)?(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*=>/.exec(inner)
  if (arrow === null) return null
  const rest = inner.slice(arrow[0].length).trim()
  const swallow = (() => {
    if (rest.startsWith("{")) {
      const bodyClose = matchBraceText(rest, 0)
      if (bodyClose === -1) return false
      if (rest.slice(bodyClose + 1).trim() !== "") return false
      return bodyIsOnlyLogs(rest.slice(1, bodyClose), CF_LOG_CALL_RE)
    }
    return logCallOnly(rest, CF_LOG_CALL_RE)
  })()
  return swallow ? { end: closeParen } : null
}

export function analyzeCfamilyCatchOnlyLogs(lines, isDocumented) {
  const san = sanitizeGoLines(lines)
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
  const hits = new Map()
  const re = /\bcatch\b/g
  let m
  while ((m = re.exec(text)) !== null) {
    if (text[m.index - 1] === ".") {
      const promiseHit = analyzePromiseCatch(text, m.index)
      if (promiseHit !== null) {
        const openIdx = lineOf(m.index)
        if (!isDocumented(openIdx, lineOf(promiseHit.end)) && !hits.has(openIdx)) hits.set(openIdx, "promise .catch callback only logs the rejection")
      }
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
    const body = text.slice(pos + 1, close)
    if (!bodyIsOnlyLogs(body, CF_LOG_CALL_RE)) continue
    const openIdx = lineOf(m.index)
    const closeIdx = lineOf(close)
    if (isDocumented(openIdx, closeIdx)) continue
    if (!hits.has(openIdx)) hits.set(openIdx, "catch block only logs the exception without propagation or recovery")
  }
  return hits
}

export function analyzePyCatchOnlyLogs(lines, kinds, bareAt, isDocumented) {
  const hits = new Map()
  for (let i = 0; i < lines.length; i++) {
    if (kinds[i] !== "code") continue
    const bare = bareAt(i)
    const m = /^(\s*)except\b[^:]*:(.*)$/.exec(bare)
    if (m === null) continue
    const exceptIndent = m[1].length
    const rest = m[2]
    let stmts = []
    let lastBody = i
    if (rest.trim() !== "") {
      stmts = splitGoStmts(rest)
    } else {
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
      stmts = splitGoStmts(bodyParts.join("\n"))
    }
    if (stmts.length === 0) continue
    if (!stmts.every((stmt) => logCallOnly(stmt, PY_LOG_CALL_RE))) continue
    if (isDocumented(i, lastBody)) continue
    hits.set(i, "except handler only logs the exception without propagation or recovery")
  }
  return hits
}
