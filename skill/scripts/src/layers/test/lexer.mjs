import { exposeGlobalThisComputedNames } from "./constants.mjs"

// Length/newline-preserving blanking with lexical goal: uncertain slash contexts stay unblanked and degrade coverage
const EXPR_KEYWORDS = new Set(["case", "delete", "void", "typeof", "instanceof", "in", "of", "await", "new", "var", "let", "const", "export", "import", "default", "extends"])
const RESTRICTED_EXPR_KEYWORDS = new Set(["return", "throw", "yield"])
const RESTRICTED_LABEL_KEYWORDS = new Set(["break", "continue"])
const STMT_KEYWORDS = new Set(["else", "do", "try", "finally"])
const CONTROL_KEYWORDS = new Set(["if", "for", "while", "switch", "catch", "with"])
const ID_START_RE = /[\p{ID_Start}_$]/u
const ID_CONTINUE_RE = /[\p{ID_Continue}_$\u200C\u200D]/u

function idStartAt(text, i) {
  return ID_START_RE.test(String.fromCodePoint(text.codePointAt(i)))
}

function idContinueLengthAt(text, i) {
  const ch = String.fromCodePoint(text.codePointAt(i))
  return ID_CONTINUE_RE.test(ch) ? ch.length : 0
}

function makeLexState() {
  return { expr: true, stack: [], prev: null, nl: false, restricted: null, routinePending: [], uncertainClose: false, uncertainCloseKind: null }
}

function popBracket(st, ch) {
  const top = st.stack[st.stack.length - 1]
  if (top?.ch === ch) return st.stack.pop()
  return null
}

function scanWordEnd(text, start) {
  let j = start + String.fromCodePoint(text.codePointAt(start)).length
  while (j < text.length) {
    const len = idContinueLengthAt(text, j)
    if (len === 0) break
    j += len
  }
  return j
}

function scanNumberEnd(text, start) {
  let j = start + 1
  while (j < text.length && /[\w$.]/.test(text[j])) j++
  return j
}

function scanJsQuotedEnd(text, start, quote) {
  let j = start + 1
  while (j < text.length) {
    if (text[j] === "\\") j += 2
    else if (text[j] === quote) return j + 1
    else if (text[j] === "\n") return j
    else j++
  }
  return j
}

function scanJsRegexEnd(text, start) {
  let j = start + 1
  let inClass = false
  while (j < text.length) {
    const c = text[j]
    if (c === "\\") j += 2
    else if (c === "\n") return -1
    else if (c === "[" && !inClass) { inClass = true; j++ }
    else if (c === "]" && inClass) { inClass = false; j++ }
    else if (c === "/" && !inClass) {
      j++
      while (j < text.length && /[A-Za-z]/.test(text[j])) j++
      return j
    } else j++
  }
  return -1
}

function scanJsTemplateEndDetailed(text, start, uncertainAt = null, tsx = false, problemAt = null) {
  let j = start + 1
  while (j < text.length) {
    if (text[j] === "\\") j += 2
    else if (text[j] === "`") return { end: j + 1, closed: true }
    else if (text[j] === "$" && text[j + 1] === "{") {
      const end = scanJsInterpolationEnd(text, j + 2, uncertainAt, tsx, problemAt)
      if (end === -1) return { end: text.length, closed: false }
      j = end
    } else j++
  }
  return { end: j, closed: false }
}

function scanJsInterpolationEnd(text, start, uncertainAt = null, tsx = false, problemAt = null) {
  const st = makeLexState()
  st.prev = "op"
  st.stack.push({ ch: "{", object: false, interp: true })
  let j = start
  while (j < text.length) {
    const c = text[j]
    if (/\s/.test(c)) {
      if (c === "\n" || c === "\r" || c === "\u2028" || c === "\u2029") st.nl = true
      j++
      continue
    }
    const tok = jsLexToken(text, j, st, null, uncertainAt, tsx, problemAt)
    if (tok.regexFail === true) problemAt?.(j, "regex")
    if (tok.commentClosed === false) problemAt?.(j, "block-comment")
    if (tok.templateClosed === false && tok.end >= text.length) problemAt?.(j, "template")
    j = tok.end
    if (c === "}" && st.stack.length === 0) return j
  }
  return -1
}

function previousNonWs(text, pos) {
  let j = pos - 1
  while (j >= 0 && /[ \t]/.test(text[j])) j--
  return j
}

function identifierStartBefore(text, end) {
  let start = end + 1
  while (start > 0) {
    let candidate = start - 1
    if (/[\uDC00-\uDFFF]/.test(text[candidate]) && /[\uD800-\uDBFF]/.test(text[candidate - 1] ?? "")) candidate--
    const ch = text.slice(candidate, start)
    if (ch === "" || !ID_CONTINUE_RE.test(ch)) break
    start = candidate
  }
  return start
}

function looksLikeLabelColon(text, colon, st) {
  if (st.stack[st.stack.length - 1]?.object === true) return false
  const end = previousNonWs(text, colon)
  if (end < 0) return false
  const identStart = identifierStartBefore(text, end)
  if (identStart > end || !idStartAt(text, identStart)) return false
  const lineStart = text.lastIndexOf("\n", identStart - 1) + 1
  return text.slice(lineStart, identStart).trim() === ""
}

function consumeRoutinePending(st) {
  for (let k = st.routinePending.length - 1; k >= 0; k--) {
    if (st.routinePending[k].depth === st.stack.length) {
      st.routinePending.splice(k, 1)
      return true
    }
  }
  return false
}

function noteNewlineInSpan(text, from, to, st) {
  if (/[\n\r\u2028\u2029]/.test(text.slice(from, to))) st.nl = true
}

function lexWordToken(text, i, st) {
  const end = scanWordEnd(text, i)
  const word = text.slice(i, end)
  const prop = st.prev === "."
  const labelCandidate = st.restricted?.type === "label" && st.restricted.labeled !== true && !prop
  if (!prop && CONTROL_KEYWORDS.has(word)) { st.expr = true; st.prev = "ctl" }
  else if (!prop && STMT_KEYWORDS.has(word)) { st.expr = true; st.prev = "stmt" }
  else if (!prop && RESTRICTED_LABEL_KEYWORDS.has(word)) {
    st.expr = true
    st.prev = "kwrestricted"
    st.restricted = { type: "label", labeled: false }
    return { end }
  } else if (!prop && RESTRICTED_EXPR_KEYWORDS.has(word)) {
    st.expr = true
    st.prev = "kwexpr"
    st.restricted = { type: "expr" }
    return { end }
  } else if (!prop && (word === "function" || word === "class")) {
    st.routinePending.push({ depth: st.stack.length })
    st.expr = true
    st.prev = "kwexpr"
  } else if (!prop && EXPR_KEYWORDS.has(word)) { st.expr = true; st.prev = "kwexpr" }
  else { st.expr = false; st.prev = "word" }
  if (st.restricted !== null) {
    if (labelCandidate) st.restricted = { type: "label", labeled: true }
    else st.restricted = null
  }
  return { end }
}

function lexQuotedToken(text, i, st, blank, quote) {
  const end = scanJsQuotedEnd(text, i, quote)
  if (blank) blank(i + 1, Math.max(i + 1, end - 1))
  st.expr = false
  st.prev = "value"
  return { end }
}

function lexTemplateToken(text, i, st, blank, uncertainAt, tsx, problemAt) {
  let uncertain = false
  const markUncertain = (offset, kind) => { uncertain = true; uncertainAt?.(offset, kind) }
  const state = scanJsTemplateEndDetailed(text, i, markUncertain, tsx, problemAt)
  if (blank && !uncertain) blank(i + 1, Math.max(i + 1, state.end - 1))
  st.expr = false
  st.prev = "value"
  return { end: state.end, templateClosed: state.closed }
}

function lexLineCommentToken(text, i, blank) {
  let j = i
  while (j < text.length && text[j] !== "\n") j++
  if (blank) blank(i, j)
  return { end: j }
}

function lexBlockCommentToken(text, i, st, blank) {
  let j = i + 2
  let closed = false
  while (j < text.length) {
    if (text[j] === "*" && text[j + 1] === "/") { closed = true; break }
    j++
  }
  j = closed ? j + 2 : text.length
  noteNewlineInSpan(text, i, j, st)
  if (blank) blank(i, j)
  return { end: j, commentClosed: closed }
}

function lexSlashToken(text, i, st, blank, uncertainAt, uncertainClose) {
  if (uncertainClose) {
    uncertainAt?.(i, st.uncertainCloseKind ?? "ambiguous-close-slash")
    st.uncertainClose = false
    st.uncertainCloseKind = null
    st.expr = true
    st.prev = "op"
    return { end: i + 1 }
  }
  if (st.expr) {
    const end = scanJsRegexEnd(text, i)
    if (end !== -1) {
      if (blank) blank(i + 1, end)
      st.expr = false
      st.prev = "value"
      return { end }
    }
    st.prev = "op"
    return { end: i + 1, regexFail: true }
  }
  st.expr = true
  st.prev = "op"
  return { end: i + 1 }
}

function lexBracketToken(text, i, st) {
  const c = text[i]
  if (c === "(") {
    st.stack.push({ ch: "(", control: st.prev === "ctl" })
    st.expr = true
    st.prev = "("
    return { end: i + 1 }
  }
  if (c === "[") {
    st.stack.push({ ch: "[" })
    st.expr = true
    st.prev = "["
    return { end: i + 1 }
  }
  if (c === "{") {
    const colon = previousNonWs(text, i)
    const labeled = text[colon] === ":" && looksLikeLabelColon(text, colon, st)
    const routine = consumeRoutinePending(st)
    // object literals open only in expression-required positions; arrow/control/statement positions open blocks
    const isObject = labeled !== true && routine !== true && st.expr === true && ["(", "[", ",", "op", "kwexpr"].includes(st.prev)
    st.stack.push({ ch: "{", object: isObject, label: labeled, routine, arrow: st.prev === "=>" })
    st.expr = true
    st.prev = "{"
    return { end: i + 1 }
  }
  if (c === ")") {
    const top = popBracket(st, "(")
    st.expr = top?.control === true
    st.prev = ")"
    return { end: i + 1 }
  }
  if (c === "]") {
    popBracket(st, "[")
    st.expr = false
    st.prev = "]"
    return { end: i + 1 }
  }
  const top = popBracket(st, "{")
  st.expr = top?.object !== true
  if (top?.arrow === true) st.expr = false
  st.prev = "}"
  if (top?.routine === true || top?.label === true) {
    st.uncertainClose = true
    st.uncertainCloseKind = top.routine === true ? "routine-close-slash" : "labeled-block-slash"
  }
  return { end: i + 1 }
}

// One token step of the lexical-goal machine; blank() is null in scan-only contexts.
function jsLexToken(text, i, st, blank, uncertainAt = null, tsx = false, problemAt = null) {
  const c = text[i]
  const newlineBefore = st.nl === true
  st.nl = false
  if (newlineBefore && st.restricted !== null) {
    st.expr = true
    st.prev = "stmt"
    st.restricted = null
  }
  const commentStart = c === "/" && (text[i + 1] === "/" || text[i + 1] === "*")
  const uncertainClose = st.uncertainClose === true
  if (!commentStart && c !== "/") {
    st.uncertainClose = false
    st.uncertainCloseKind = null
  }
  if (idStartAt(text, i)) return lexWordToken(text, i, st)
  if (st.restricted !== null) st.restricted = null
  if (/\d/.test(c)) {
    st.expr = false
    st.prev = "value"
    return { end: scanNumberEnd(text, i) }
  }
  if (c === '"' || c === "'") return lexQuotedToken(text, i, st, blank, c)
  if (c === "`") return lexTemplateToken(text, i, st, blank, uncertainAt, tsx, problemAt)
  if (c === "/" && text[i + 1] === "/") return lexLineCommentToken(text, i, blank)
  if (c === "/" && text[i + 1] === "*") return lexBlockCommentToken(text, i, st, blank)
  if (tsx && c === "<" && text[i + 1] === "/") {
    uncertainAt?.(i, "tsx-angle")
    st.expr = true
    st.prev = "op"
    return { end: i + 2 }
  }
  if (tsx && c === "/" && text[i + 1] === ">") {
    uncertainAt?.(i, "tsx-angle")
    st.expr = false
    st.prev = "value"
    return { end: i + 2 }
  }
  if (tsx && c === "<" && st.expr === true && (text[i + 1] === ">" || idStartAt(text, i + 1))) uncertainAt?.(i, "tsx-angle")
  if (c === "/") return lexSlashToken(text, i, st, blank, uncertainAt, uncertainClose)
  if ((c === "+" || c === "-") && text[i + 1] === c) return { end: i + 2 }
  if (c === "=" && text[i + 1] === ">") {
    st.expr = true
    st.prev = "=>"
    return { end: i + 2 }
  }
  if (c === "?" && text[i + 1] === "." && !/\d/.test(text[i + 2] ?? "")) {
    st.expr = true
    st.prev = "."
    return { end: i + 2 }
  }
  if (c === ".") {
    st.expr = true
    st.prev = "."
    return { end: i + 1 }
  }
  if (c === "(" || c === "[" || c === "{" || c === ")" || c === "]" || c === "}") return lexBracketToken(text, i, st)
  if (c === ";" || c === ",") {
    st.expr = true
    st.prev = c
    return { end: i + 1 }
  }
  st.expr = true
  st.prev = "op"
  return { end: i + 1 }
}

function inferTsxMode(text, rel) {
  if (typeof rel === "string" && /\.[jt]sx$/i.test(rel)) return true
  return /<\/|\/>/.test(text)
}

function blankerOptions(text, opts) {
  const rel = typeof opts === "string" ? opts : opts?.rel
  return { rel, tsx: opts?.tsx === true || inferTsxMode(text, rel) }
}

function analyzeJsBlanking(text, opts = {}) {
  const options = blankerOptions(text, opts)
  const out = text.split("")
  const n = text.length
  let i = 0
  let desync = null
  const noteDesync = (kind, offset) => {
    if (desync === null) desync = { kind, offset }
  }
  const problemAt = (offset, kind) => noteDesync(kind, offset)
  const uncertainAt = (offset, kind) => problemAt(offset, `uncertain-${kind}`)
  const blank = (from, to) => {
    for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " "
  }
  const st = makeLexState()
  while (i < n) {
    const c = text[i]
    if (/\s/.test(c)) {
      if (c === "\n" || c === "\r" || c === "\u2028" || c === "\u2029") st.nl = true
      i++
      continue
    }
    const tok = jsLexToken(text, i, st, blank, uncertainAt, options.tsx, problemAt)
    if (tok.regexFail === true) noteDesync("regex", i)
    if (tok.commentClosed === false) noteDesync("block-comment", i)
    if (tok.templateClosed === false && tok.end >= n) noteDesync("template", i)
    i = tok.end
  }
  exposeGlobalThisComputedNames(text, out)
  return { text: out.join(""), desync }
}

export function blankJsCommentsStrings(text, opts = {}) {
  return analyzeJsBlanking(text, opts).text
}

export function detectJsBlankerDesync(text, opts = {}) {
  return analyzeJsBlanking(text, opts).desync
}

