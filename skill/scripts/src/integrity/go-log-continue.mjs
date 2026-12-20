// stringMark writes a non-space token at the opening quote so consumers tell a literal apart from blanked whitespace
export function sanitizeGoLines(lines, stringMark = null) {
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
        chars[i] = stringMark ?? " "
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


// binary-search line index over joined text: shared by the cfamily scanners that report findings by line
export function makeLineIndex(text) {
  const starts = [0]
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") starts.push(i + 1)
  }
  const lineOf = (offset) => {
    let lo = 0
    let hi = starts.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (starts[mid] <= offset) lo = mid
      else hi = mid - 1
    }
    return lo
  }
  return { starts, lineOf }
}

export function matchPairText(text, open, openCh, closeCh) {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === openCh) depth++
    else if (text[i] === closeCh) {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

export function matchParenText(text, open) {
  return matchPairText(text, open, "(", ")")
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

// multi-name result groups share their type: `(err, x error)` makes err an error even without adjacency
function goResultsNamedErr(returns) {
  const t = returns.trim()
  if (!t.startsWith("(")) return /\berr\s+error\b/.test(t)
  const close = matchParenText(t, 0)
  if (close === -1) return false
  const inner = t.slice(1, close)
  const parts = []
  let depth = 0
  let cur = ""
  for (const ch of inner) {
    if (ch === "(" || ch === "[") depth++
    else if (ch === ")" || ch === "]") depth--
    if (ch === "," && depth === 0) {
      parts.push(cur)
      cur = ""
      continue
    }
    cur += ch
  }
  parts.push(cur)
  let pending = []
  for (const part of parts) {
    const p = part.trim()
    if (p === "") continue
    if (/^[A-Za-z_]\w*$/.test(p)) {
      pending.push(p)
      continue
    }
    const m = /^([A-Za-z_]\w*)\s+(.+)$/.exec(p)
    if (m !== null) {
      const names = [...pending, m[1]]
      pending = []
      if (names.includes("err") && /\berror\b/.test(m[2])) return true
    } else {
      pending = []
    }
  }
  return false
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
    funcs.push({ startLine: i, endLine: close.line, namedErr: goResultsNamedErr(returns) })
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
        namedErr: goResultsNamedErr(rest),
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

// dot-import is a documented residual; explicit non-stdlib binding of `log` drops the default-stdlib assumption
function collectGoLogAliases(rawLines) {
  const aliases = new Set(["log"])
  const specRe = /^\s*(?:import\s+)?(?:(\.|_|[A-Za-z_]\w*)\s+)?"([^"]+)"\s*(?:\/\/.*)?$/
  for (const line of rawLines) {
    const m = specRe.exec(line)
    if (m === null) continue
    const [, name, path] = m
    if (name === "." || name === "_") continue
    if (path === "log") {
      aliases.add(name ?? "log")
      continue
    }
    if (name === "log") aliases.delete("log")
    if (path === "github.com/sirupsen/logrus") aliases.add(name ?? "logrus")
  }
  return aliases
}

const GO_ERR_IF_RE = /\bif\s+(?:([^;{}]+);\s*)?err\s*!=\s*nil\s*\{/
const GO_ERR_ASSIGN_RE = /(?:^|[,\s;{}])err\s*(?::=|=(?!=))/
const GO_ERR_REASSIGN_RE = /(?:^|[,\s;{}])err\s*=(?!=)/
const GO_TERMINATE_RE = /\bpanic\s*\(|\bos\.Exit\s*\(|\b\w+\.Fatal(?:f|ln)?\s*\(/

// method-receiver use (`err.Error()`) loses the error value; only a standalone err token is propagation evidence
function mentionsErrValue(text) {
  return /\berr\b/.test(text.replace(/\berr\s*\./g, ""))
}

function assignWrapsErrThrough(stmt) {
  const noLhs = stmt.replace(/\berr\b/, "")
  return mentionsErrValue(noLhs)
}

function extractBraceBody(goLines, openLine, openCol, close) {
  if (openLine === close.line) return goLines[openLine].slice(openCol + 1, close.col)
  const parts = [goLines[openLine].slice(openCol + 1)]
  for (let lineNo = openLine + 1; lineNo < close.line; lineNo++) parts.push(goLines[lineNo])
  parts.push(goLines[close.line].slice(0, close.col))
  return parts.join("\n")
}

export function splitGoStmts(body) {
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

// pure swallow = every statement is err-logging, continue (item skip abandons the error), or a non-propagating return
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
    if (/^continue\b/.test(t)) continue
    if (/^return\b/.test(t)) {
      const rest = t.replace(/^return\b/, "").trim()
      if (rest === "" ? namedErr : mentionsErrValue(rest)) return false
      continue
    }
    return false
  }
  return sawLog
}

// backward scan descends into enclosing scopes so intervening non-assigning statements cannot hide provenance
function goErrProvenance(goLines, kinds, depths, scopeStart, index, init, beforeIf = "") {
  let source = init ?? null
  let line = index
  if (source === null && GO_ERR_ASSIGN_RE.test(beforeIf)) source = beforeIf
  if (source === null) {
    let level = depths[index]
    for (let j = index - 1; j >= scopeStart; j--) {
      if (depths[j] > level) continue
      if (depths[j] < level) level = depths[j]
      if (kinds[j] === "blank" || kinds[j] === "comment" || kinds[j] === "doc") continue
      if (!GO_ERR_ASSIGN_RE.test(goLines[j])) continue
      source = goLines[j]
      line = j
      break
    }
  }
  if (source === null || !GO_ERR_ASSIGN_RE.test(source)) return null
  return { source, line }
}

const GO_ERR_SHORT_DECL_RE = /(?:^|[,\s;{}])err\s*:=/

// scope of a short-declared binding ends where its enclosing block closes; later returns reference a different binding
function goBlockScopeEnd(goLines, startLine, endLine, baseDepth) {
  let depth = baseDepth
  for (let lineNo = startLine; lineNo <= endLine; lineNo++) {
    for (const ch of goLines[lineNo]) {
      if (ch === "{") depth++
      else if (ch === "}") {
        depth--
        if (depth < baseDepth) return lineNo
      }
    }
  }
  return endLine
}

// scan spans all depths: shallow exits decisive, nested returns partial evidence, overwrite kills provenance
function goAfterBlockErrPropagates(goLines, close, endLine, namedErr, closures, selfClosure, scopeEnd = Infinity) {
  let depth = 0
  let parens = 0
  let cur = ""
  let startDepth = 0
  let startLine = close.line
  let result = false
  let done = false
  let nestedSwallow = false
  let nestedProp = false
  const inClosure = (line) =>
    closures.some(
      (c) => c !== selfClosure && line >= c.startLine && line <= c.endLine,
    )
  const examine = () => {
    const t = cur.trim()
    cur = ""
    if (t === "" || done) return
    const shallow = startDepth <= 0
    const closure = inClosure(startLine)
    const assignRe = shallow && !closure ? GO_ERR_ASSIGN_RE : GO_ERR_REASSIGN_RE
    if (assignRe.test(t)) {
      if (!assignWrapsErrThrough(t)) {
        result = false
        done = true
        return
      }
    }
    if (closure) return
    if (/^return\b/.test(t.replace(/^[};\s]+/, ""))) {
      const rest = t.replace(/^[};\s]+/, "").replace(/^return\b/, "").trim()
      const prop = (rest === "" ? namedErr : mentionsErrValue(rest)) && startLine <= scopeEnd
      if (shallow) {
        result = prop
        done = true
      } else if (prop) nestedProp = true
      else nestedSwallow = true
      return
    }
    if (shallow && GO_TERMINATE_RE.test(t)) {
      result = true
      done = true
    }
  }
  const resetStart = (lineNo) => {
    startDepth = depth
    startLine = lineNo
  }
  resetStart(close.line)
  outer: for (let lineNo = close.line; lineNo <= endLine; lineNo++) {
    const line = goLines[lineNo]
    const from = lineNo === close.line ? close.col + 1 : 0
    for (let col = from; col < line.length; col++) {
      const ch = line[col]
      if (ch === "(" || ch === "[") parens++
      else if (ch === ")" || ch === "]") parens--
      if (parens === 0 && (ch === "{" || ch === "}")) {
        examine()
        if (done) break outer
        if (ch === "{") depth++
        else depth--
        resetStart(lineNo)
        continue
      }
      if (ch === ";" && parens === 0) {
        examine()
        if (done) break outer
        resetStart(lineNo)
        continue
      }
      if (cur.trim() === "" && ch !== " ") resetStart(lineNo)
      cur += ch
    }
    if (done) break
    if (parens === 0) {
      examine()
      resetStart(lineNo + 1)
    }
  }
  if (!done) result = nestedProp && !nestedSwallow
  return result && !nestedSwallow
}

export function analyzeGoLogContinues(lines, kinds, isDocumented) {
  const goLines = sanitizeGoLines(lines)
  const depths = goLineDepths(goLines)
  const funcs = collectGoErrorFunctions(goLines)
  const closures = collectGoClosures(goLines)
  const aliases = collectGoLogAliases(lines)
  const alt = [...aliases].join("|") || "µnused"
  const logRe = new RegExp("^(?:(?:" + alt + ")\\.(?:Println|Printf|Print)|slog\\.(?:ErrorContext|Error))\\s*\\(")
  const scopes = [...funcs.map((f) => ({ ...f, self: null }))]
  for (const c of closures) {
    if (c.errorReturning) scopes.push({ startLine: c.startLine, endLine: c.endLine, namedErr: c.namedErr, self: c })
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
      const prov = goErrProvenance(goLines, kinds, depths, fn.startLine, i, m[1] ?? null, goLines[i].slice(0, m.index))
      if (prov === null) continue
      let scopeEnd = Infinity
      if (m[1] != null && GO_ERR_SHORT_DECL_RE.test(m[1])) {
        scopeEnd = close.line
      } else if (GO_ERR_SHORT_DECL_RE.test(prov.source) && !GO_ERR_SHORT_DECL_RE.test(goLines[i].slice(0, m.index))) {
        scopeEnd = goBlockScopeEnd(goLines, prov.line, fn.endLine, depths[prov.line])
      }
      const body = extractBraceBody(goLines, i, openCol, close)
      if (!goErrBodyIsSwallow(body, logRe, fn.namedErr)) continue
      if (isDocumented(i, close.line)) continue
      if (goAfterBlockErrPropagates(goLines, close, fn.endLine, fn.namedErr, closures, fn.self, scopeEnd)) continue
      hits.set(i, "log-only error handling without propagation in an error-returning function")
    }
  }
  return hits
}
