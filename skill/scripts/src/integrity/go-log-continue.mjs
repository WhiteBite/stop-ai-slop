function sanitizeGoLines(lines) {
  const out = []
  let block = false
  let quote = null
  let esc = false
  for (const line of lines) {
    const chars = line.split("")
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i]
      const next = chars[i + 1]
      if (block) {
        chars[i] = " "
        if (ch === "*" && next === "/") {
          chars[i + 1] = " "
          i++
          block = false
        }
        continue
      }
      if (quote !== null) {
        chars[i] = " "
        if (quote !== "`" && esc) {
          esc = false
          continue
        }
        if (quote !== "`" && ch === "\\") {
          esc = true
          continue
        }
        if (ch === quote) quote = null
        continue
      }
      if (ch === "/" && next === "/") {
        for (let j = i; j < chars.length; j++) chars[j] = " "
        break
      }
      if (ch === "/" && next === "*") {
        chars[i] = " "
        chars[i + 1] = " "
        i++
        block = true
        continue
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch
        chars[i] = " "
      }
    }
    out.push(chars.join(""))
  }
  return out
}

function findMatchingBrace(goLines, startLine, startCol) {
  let depth = 0
  for (let lineNo = startLine; lineNo < goLines.length; lineNo++) {
    const line = goLines[lineNo]
    const from = lineNo === startLine ? startCol : 0
    for (let col = from; col < line.length; col++) {
      const ch = line[col]
      if (ch === "{") depth++
      else if (ch === "}") {
        depth--
        if (depth === 0) return { line: lineNo, col }
      }
    }
  }
  return null
}

function matchParenText(text, open) {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === "(") depth++
    else if (text[i] === ")") {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

function scanGoSignature(goLines, startLine) {
  let sig = ""
  let parens = 0
  for (let lineNo = startLine; lineNo < goLines.length; lineNo++) {
    const line = goLines[lineNo]
    for (let col = 0; col < line.length; col++) {
      const ch = line[col]
      if (ch === "(") parens++
      else if (ch === ")") parens--
      if (ch === "{" && parens === 0) return { sig, openLine: lineNo, openCol: col }
      sig += ch
    }
    sig += "\n"
  }
  return null
}

function collectGoErrorFunctions(goLines) {
  const funcs = []
  const headRe = /^\s*func\s+(?:\([^()]*\)\s*)?[A-Za-z_]\w*(?:\[[^\]]*\])?\s*\(/
  for (let i = 0; i < goLines.length; i++) {
    if (!/^\s*func\s/.test(goLines[i])) continue
    const scanned = scanGoSignature(goLines, i)
    if (scanned === null) continue
    const head = headRe.exec(scanned.sig)
    if (head === null) continue
    const paramsOpen = head[0].length - 1
    const paramsEnd = matchParenText(scanned.sig, paramsOpen)
    if (paramsEnd === -1) continue
    const returns = scanned.sig.slice(paramsEnd + 1)
    if (!/\berror\b/.test(returns)) continue
    const close = findMatchingBrace(goLines, scanned.openLine, scanned.openCol)
    if (close === null) continue
    funcs.push({ startLine: i, endLine: close.line, namedErr: /\berr\s+error\b/.test(returns) })
  }
  return funcs
}

function scanGoLiteralSig(goLines, startLine, startCol) {
  let sig = ""
  let parens = 0
  for (let lineNo = startLine; lineNo < Math.min(goLines.length, startLine + 8); lineNo++) {
    const line = goLines[lineNo]
    const from = lineNo === startLine ? startCol : 0
    for (let col = from; col < line.length; col++) {
      const ch = line[col]
      if (ch === "(") parens++
      else if (ch === ")") parens--
      if (ch === "{" && parens === 0) return { sig, openLine: lineNo, openCol: col }
      sig += ch
    }
    sig += "\n"
  }
  return null
}

// method declaration has Name( after the receiver close-paren; a function literal proceeds to results/body
function collectGoClosures(goLines) {
  const intervals = []
  const re = /\bfunc\s*\(/g
  for (let i = 0; i < goLines.length; i++) {
    re.lastIndex = 0
    let m
    while ((m = re.exec(goLines[i])) !== null) {
      const scanned = scanGoLiteralSig(goLines, i, m.index)
      if (scanned === null) continue
      const head = /^func\s*\(/.exec(scanned.sig)
      if (head === null) continue
      const paramsEnd = matchParenText(scanned.sig, head[0].length - 1)
      if (paramsEnd === -1) continue
      const rest = scanned.sig.slice(paramsEnd + 1)
      if (/^\s*(?!func\b)[A-Za-z_]\w*\s*(?:\[[^\]]*\])?\s*\(/.test(rest)) continue
      const close = findMatchingBrace(goLines, scanned.openLine, scanned.openCol)
      if (close === null) continue
      intervals.push({
        startLine: scanned.openLine,
        endLine: close.line,
        errorReturning: /\berror\b/.test(rest),
        namedErr: /\berr\s+error\b/.test(rest),
      })
    }
  }
  return intervals
}

function goLineDepths(goLines) {
  const depths = new Array(goLines.length)
  let depth = 0
  for (let i = 0; i < goLines.length; i++) {
    depths[i] = depth
    for (const ch of goLines[i]) {
      if (ch === "{") depth++
      else if (ch === "}") depth--
    }
  }
  return depths
}

// dot-imported stdlib log is a documented residual: bare Println without qualifier is too generic to flag
function collectGoLogAliases(rawLines) {
  const aliases = new Set(["log"])
  const specRe = /^\s*(?:import\s+)?(?:(\.|_|[A-Za-z_]\w*)\s+)?"(log|github\.com\/sirupsen\/logrus)"\s*(?:\/\/.*)?$/
  for (const line of rawLines) {
    const m = specRe.exec(line)
    if (m === null) continue
    const [, name, path] = m
    if (name === "." || name === "_") continue
    if (path === "log") aliases.add(name ?? "log")
    else if (name != null) aliases.add(name)
  }
  return aliases
}

const GO_ERR_IF_RE = /\bif\s+(?:([^;{}]+);\s*)?err\s*!=\s*nil\s*\{/
const GO_ERR_ASSIGN_RE = /(?:^|[,\s;{}])err\s*(?::=|=(?!=))/
const GO_CLEANUP_CALL_RE = /\.(?:Close|Stop|Shutdown|Done)\s*\(/
const GO_TERMINATE_RE = /\bpanic\s*\(|\bos\.Exit\s*\(|\b\w+\.Fatal(?:f|ln)?\s*\(/

function extractBraceBody(goLines, openLine, openCol, close) {
  if (openLine === close.line) return goLines[openLine].slice(openCol + 1, close.col)
  const parts = [goLines[openLine].slice(openCol + 1)]
  for (let lineNo = openLine + 1; lineNo < close.line; lineNo++) parts.push(goLines[lineNo])
  parts.push(goLines[close.line].slice(0, close.col))
  return parts.join("\n")
}

function splitGoStmts(body) {
  const stmts = []
  let depth = 0
  let cur = ""
  const push = () => {
    if (cur.trim() !== "") stmts.push(cur)
    cur = ""
  }
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (ch === "(" || ch === "[") depth++
    else if (ch === ")" || ch === "]") depth--
    if (depth === 0 && (ch === ";" || ch === "\n")) {
      push()
      continue
    }
    cur += ch
  }
  push()
  return stmts
}

// a block is a pure swallow when every statement is either an err-logging call or a non-propagating return
function goErrBodyIsSwallow(body, logRe, namedErr) {
  const stmts = splitGoStmts(body)
  let sawLog = false
  for (const stmt of stmts) {
    const t = stmt.trim()
    const lm = logRe.exec(t)
    if (lm !== null) {
      const open = lm[0].length - 1
      const close = matchParenText(t, open)
      if (close === -1) return false
      if (!/\berr\b/.test(t.slice(open + 1, close))) return false
      sawLog = true
      continue
    }
    if (/^return\b/.test(t)) {
      const rest = t.replace(/^return\b/, "").trim()
      if (rest === "" ? namedErr : /\berr\b/.test(rest)) return false
      continue
    }
    return false
  }
  return sawLog
}

// backward scan descends into enclosing scopes so intervening non-assigning statements cannot hide provenance
function goErrProvenance(goLines, kinds, depths, scopeStart, index, init, beforeIf = "") {
  let source = init ?? null
  if (source === null && GO_ERR_ASSIGN_RE.test(beforeIf)) source = beforeIf
  if (source === null) {
    let level = depths[index]
    for (let j = index - 1; j >= scopeStart; j--) {
      if (depths[j] > level) continue
      if (depths[j] < level) level = depths[j]
      if (kinds[j] === "blank" || kinds[j] === "comment" || kinds[j] === "doc") continue
      if (!GO_ERR_ASSIGN_RE.test(goLines[j])) continue
      source = goLines[j]
      break
    }
  }
  if (source === null || !GO_ERR_ASSIGN_RE.test(source)) return null
  return source
}

// same-block forward scan: propagation before err-overwrite or block end exempts the tee pattern without adjacency
function goAfterBlockErrPropagates(goLines, close, endLine, namedErr) {
  let depth = 0
  let parens = 0
  let cur = ""
  let result = false
  let done = false
  const examine = (stmt) => {
    const t = stmt.trim()
    if (t === "") return
    if (GO_ERR_ASSIGN_RE.test(t) || GO_TERMINATE_RE.test(t)) {
      result = GO_TERMINATE_RE.test(t)
      done = true
      return
    }
    if (/^return\b/.test(t)) {
      const rest = t.replace(/^return\b/, "").trim()
      result = rest === "" ? namedErr : /\berr\b/.test(rest)
      done = true
    }
  }
  outer: for (let lineNo = close.line; lineNo <= endLine; lineNo++) {
    const line = goLines[lineNo]
    const from = lineNo === close.line ? close.col + 1 : 0
    for (let col = from; col < line.length; col++) {
      const ch = line[col]
      if (ch === "(" || ch === "[") parens++
      else if (ch === ")" || ch === "]") parens--
      else if (parens === 0 && ch === "{") depth++
      else if (parens === 0 && ch === "}") {
        depth--
        if (depth < 0) {
          examine(cur)
          break outer
        }
      }
      if (depth === 0 && parens === 0 && ch === ";") {
        examine(cur)
        cur = ""
        if (done) break outer
        continue
      }
      if (depth === 0) cur += ch
    }
    if (done) break
    if (depth === 0 && parens === 0) {
      examine(cur)
      cur = ""
    }
  }
  return result
}

export function analyzeGoLogContinues(lines, kinds, isDocumented) {
  const goLines = sanitizeGoLines(lines)
  const depths = goLineDepths(goLines)
  const funcs = collectGoErrorFunctions(goLines)
  const closures = collectGoClosures(goLines)
  const aliases = collectGoLogAliases(lines)
  const alt = [...aliases].join("|")
  const logRe = new RegExp("^(?:(?:" + alt + ")\\.(?:Println|Printf|Print)|slog\\.(?:ErrorContext|Error))\\s*\\(")
  const scopes = [...funcs]
  for (const c of closures) {
    if (c.errorReturning) scopes.push({ startLine: c.startLine, endLine: c.endLine, namedErr: c.namedErr })
  }
  const nestedIn = (scope, lineNo) =>
    closures.some(
      (c) => lineNo >= c.startLine && lineNo <= c.endLine && (c.startLine > scope.startLine || c.endLine < scope.endLine),
    )
  const hits = new Map()
  for (const fn of scopes) {
    for (let i = fn.startLine; i <= fn.endLine; i++) {
      if (kinds[i] !== "code" || nestedIn(fn, i)) continue
      const m = GO_ERR_IF_RE.exec(goLines[i])
      if (m === null) continue
      const openCol = goLines[i].indexOf("{", m.index)
      if (openCol === -1) continue
      const close = findMatchingBrace(goLines, i, openCol)
      if (close === null || close.line > fn.endLine) continue
      const source = goErrProvenance(goLines, kinds, depths, fn.startLine, i, m[1] ?? null, goLines[i].slice(0, m.index))
      if (source === null || GO_CLEANUP_CALL_RE.test(source)) continue
      const body = extractBraceBody(goLines, i, openCol, close)
      if (!goErrBodyIsSwallow(body, logRe, fn.namedErr)) continue
      if (isDocumented(i, close.line)) continue
      if (goAfterBlockErrPropagates(goLines, close, fn.endLine, fn.namedErr)) continue
      hits.set(i, "log-only error handling without propagation in an error-returning function")
    }
  }
  return hits
}
