// Test-file detection is centralized here: rules and coverage accounting must agree on one table.
import { dataOnlyEnd, evalConstStringExpr, exposeGlobalThisComputedNames } from "./constants.mjs"

// runner-default naming: jest/vitest test|spec forms plus node --test exact names and test affixes
const TEST_NAME_RE = /\.(?:test|spec)\.[^./]+$/i
const TEST_AFFIX_RE = /(?:^|\/)(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)test-[^/]+\.[cm]?[jt]sx?$|(?:^|\/)[^/]+-test\.[cm]?[jt]sx?$|(?:^|\/)[^/]+_test\.[cm]?[jt]sx?$/i
const TEST_PY_RE = /(?:^|\/)test_[^/]+\.py$|(?:^|\/)[^/]+_test\.py$/i
const TEST_DIR_RE = /(?:^|\/)(?:tests?|__tests__|spec)\//i
const CONFTEST_RE = /(?:^|\/)conftest\.py$/i

export function isTestFilePath(rel) {
  const norm = String(rel).replaceAll("\\", "/")
  if (CONFTEST_RE.test(norm) || TEST_DIR_RE.test(norm)) return true
  // pytest does not collect foo.test.py by default; python strong forms are only test_*.py and *_test.py
  if (/\.py$/i.test(norm)) return TEST_PY_RE.test(norm)
  return TEST_NAME_RE.test(norm) || TEST_AFFIX_RE.test(norm)
}

// conftest and package-init files are fixtures glue, not test-bearing units: they never count as extraction gaps
export function isExtractionCoverageRelevant(rel) {
  const norm = String(rel).replaceAll("\\", "/")
  if (CONFTEST_RE.test(norm) || /(?:^|\/)__init__\.py$/i.test(norm)) return false
  return isTestFilePath(norm)
}

// strong-name table tracks runner defaults; custom include configs are a documented blindness class
export function hasStrongTestFileName(rel) {
  const norm = String(rel).replaceAll("\\", "/")
  if (/\.py$/i.test(norm)) return TEST_PY_RE.test(norm)
  // jest collects all of __tests__/, node --test all of test/ — dir membership is strong pickup for JS
  if (/(?:^|\/)(?:test|__tests__)[/]/i.test(norm)) return true
  return TEST_NAME_RE.test(norm) || TEST_AFFIX_RE.test(norm)
}

export const JS_TS_TEST_RE = /\.(?:[cm]?[jt]sx?)$/i
export const PY_TEST_RE = /\.py$/i

// Length/newline-preserving blanking with lexical goal: `/` after operands is division (ASI never inserts before it), else regex
const EXPR_KEYWORDS = new Set(["return", "throw", "case", "delete", "void", "typeof", "instanceof", "in", "of", "yield", "await", "new", "var", "let", "const", "function", "class", "export", "import", "default", "extends"])
const STMT_KEYWORDS = new Set(["else", "do", "try", "finally"])
const CONTROL_KEYWORDS = new Set(["if", "for", "while", "switch", "catch", "with"])

function makeLexState() {
  return { expr: true, stack: [], prev: null }
}

function popBracket(st, ch) {
  const top = st.stack[st.stack.length - 1]
  if (top?.ch === ch) return st.stack.pop()
  return null
}

// One token step of the lexical-goal machine; blank() is null in scan-only contexts.
function jsLexToken(text, i, st, blank) {
  const n = text.length
  const c = text[i]
  if (/[A-Za-z_$]/.test(c)) {
    const end = scanWordEnd(text, i)
    const word = text.slice(i, end)
    const prop = st.prev === "."
    if (!prop && CONTROL_KEYWORDS.has(word)) { st.expr = true; st.prev = "ctl" }
    else if (!prop && STMT_KEYWORDS.has(word)) { st.expr = true; st.prev = "stmt" }
    else if (!prop && EXPR_KEYWORDS.has(word)) { st.expr = true; st.prev = "kwexpr" }
    else { st.expr = false; st.prev = "word" }
    return { end }
  }
  if (/\d/.test(c)) {
    st.expr = false
    st.prev = "value"
    return { end: scanNumberEnd(text, i) }
  }
  if (c === '"' || c === "'") {
    const end = scanJsQuotedEnd(text, i, c)
    if (blank) blank(i + 1, Math.max(i + 1, end - 1))
    st.expr = false
    st.prev = "value"
    return { end }
  }
  if (c === "`") {
    const state = scanJsTemplateEndDetailed(text, i)
    if (blank) blank(i + 1, Math.max(i + 1, state.end - 1))
    st.expr = false
    st.prev = "value"
    return { end: state.end, templateClosed: state.closed }
  }
  if (c === "/" && text[i + 1] === "/") {
    let j = i
    while (j < n && text[j] !== "\n") j++
    if (blank) blank(i, j)
    return { end: j }
  }
  if (c === "/" && text[i + 1] === "*") {
    let j = i + 2
    let closed = false
    while (j < n) {
      if (text[j] === "*" && text[j + 1] === "/") { closed = true; break }
      j++
    }
    j = closed ? j + 2 : n
    if (blank) blank(i, j)
    return { end: j, commentClosed: closed }
  }
  if (c === "/") {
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
  if ((c === "+" || c === "-") && text[i + 1] === c) {
    return { end: i + 2 }
  }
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
    // object literals open only in expression-required positions; arrow/control/statement positions open blocks
    const isObject = st.expr === true && ["(", "[", ",", "op", "kwexpr"].includes(st.prev)
    st.stack.push({ ch: "{", object: isObject })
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
  if (c === "}") {
    const top = popBracket(st, "{")
    st.expr = top?.object !== true
    st.prev = "}"
    return { end: i + 1 }
  }
  if (c === ";" || c === ",") {
    st.expr = true
    st.prev = c
    return { end: i + 1 }
  }
  st.expr = true
  st.prev = "op"
  return { end: i + 1 }
}


function scanWordEnd(text, start) {
  let j = start + 1
  while (j < text.length && /[\w$]/.test(text[j])) j++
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

function scanJsTemplateEndDetailed(text, start) {
  let j = start + 1
  while (j < text.length) {
    if (text[j] === "\\") j += 2
    else if (text[j] === "`") return { end: j + 1, closed: true }
    else if (text[j] === "$" && text[j + 1] === "{") {
      const end = scanJsInterpolationEnd(text, j + 2)
      if (end === -1) return { end: text.length, closed: false }
      j = end
    } else j++
  }
  return { end: j, closed: false }
}

function scanJsInterpolationEnd(text, start) {
  const st = makeLexState()
  st.stack.push({ ch: "{", object: false, interp: true })
  let j = start
  while (j < text.length) {
    const c = text[j]
    if (/\s/.test(c)) { j++; continue }
    const tok = jsLexToken(text, j, st, null)
    j = tok.end
    if (c === "}" && st.stack.length === 0) return j
  }
  return -1
}

function analyzeJsBlanking(text) {
  const out = text.split("")
  const n = text.length
  let i = 0
  let desync = null
  const noteDesync = (kind, offset) => {
    if (desync === null) desync = { kind, offset }
  }
  const blank = (from, to) => {
    for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " "
  }
  const st = makeLexState()
  while (i < n) {
    const c = text[i]
    if (/\s/.test(c)) { i++; continue }
    const tok = jsLexToken(text, i, st, blank)
    if (tok.regexFail === true && !text.slice(i).includes("\n")) noteDesync("regex", i)
    if (tok.commentClosed === false) noteDesync("block-comment", i)
    if (tok.templateClosed === false && tok.end >= n) noteDesync("template", i)
    i = tok.end
  }
  exposeGlobalThisComputedNames(text, out)
  return { text: out.join(""), desync }
}

export function blankJsCommentsStrings(text) {
  return analyzeJsBlanking(text).text
}

export function detectJsBlankerDesync(text) {
  return analyzeJsBlanking(text).desync
}

// PEP 701: f-string expression regions are real code, so blanking keeps their brackets visible for continuation
function pyFStringPrefixAt(text, quoteIdx) {
  let j = quoteIdx - 1
  let prefix = ""
  while (j >= 0 && /[rRbBfF]/.test(text[j]) && prefix.length < 2) {
    prefix = text[j] + prefix
    j--
  }
  if (prefix === "" || !/[fF]/.test(prefix)) return false
  return !/[\w]/.test(text[j] ?? "")
}

// PEP 701: literal spec text is blanked against bracket leakage; nested fields recurse as expressions
function scanPyReplacementFieldEnd(text, start, scanStringEnd, blankSpans = null) {
  const n = text.length
  let depth = 0
  let spec = false
  let litStart = -1
  let j = start
  const flushSpec = (to) => {
    if (blankSpans !== null && litStart !== -1 && to > litStart) blankSpans.push([litStart, to])
  }
  while (j < n) {
    const c = text[j]
    if (!spec) {
      if (c === '"' || c === "'") { j = scanStringEnd(j); continue }
      if (c === "#") {
        while (j < n && text[j] !== "\n") j++
        continue
      }
      if (c === "(" || c === "[" || c === "{") { depth++; j++; continue }
      if (c === ")" || c === "]") { depth = Math.max(0, depth - 1); j++; continue }
      if (c === "}") {
        if (depth === 0) return j + 1
        depth--
        j++
        continue
      }
      if (c === ":" && depth === 0) { spec = true; litStart = j + 1; j++; continue }
      j++
      continue
    }
    if (c === "{") {
      if (text[j + 1] === "{") { j += 2; continue }
      flushSpec(j)
      litStart = -1
      j = scanPyReplacementFieldEnd(text, j + 1, scanStringEnd, blankSpans)
      litStart = j
      continue
    }
    if (c === "}") {
      if (text[j + 1] === "}") { j += 2; continue }
      flushSpec(j)
      return j + 1
    }
    j++
  }
  flushSpec(n)
  return n
}

function scanPyFStringEnd(text, start, quote, triple, exprSpans, blankSpans) {
  const n = text.length
  let i = start + (triple ? 3 : 1)
  const scanStringEnd = (pos) => {
    const q = text[pos]
    const isTriple = text.slice(pos, pos + 3) === q.repeat(3)
    const bodyStart = pos + (isTriple ? 3 : 1)
    if (pyFStringPrefixAt(text, pos)) {
      return scanPyFStringEnd(text, pos, q, isTriple, exprSpans, blankSpans)
    }
    let k = bodyStart
    while (k < n) {
      if (text[k] === "\\") k += 2
      else if (isTriple && text.slice(k, k + 3) === q.repeat(3)) {
        blankSpans.push([bodyStart, k])
        return k + 3
      } else if (!isTriple && text[k] === q) {
        blankSpans.push([bodyStart, k])
        return k + 1
      } else if (!isTriple && text[k] === "\n") {
        blankSpans.push([bodyStart, k])
        return k
      } else k++
    }
    blankSpans.push([bodyStart, k])
    return k
  }
  let litStart = i
  const flushLiteral = (to) => {
    if (to > litStart) blankSpans.push([litStart, to])
  }
  while (i < n) {
    const c = text[i]
    if (c === "\\") { i += 2; continue }
    if (triple && text.slice(i, i + 3) === quote.repeat(3)) {
      flushLiteral(i)
      return i + 3
    }
    if (!triple && c === quote) {
      flushLiteral(i)
      return i + 1
    }
    if (!triple && c === "\n") {
      flushLiteral(i)
      return i
    }
    if (c === "{") {
      if (text[i + 1] === "{") { i += 2; continue }
      flushLiteral(i)
      const exprStart = i
      const fieldEnd = scanPyReplacementFieldEnd(text, i + 1, scanStringEnd, blankSpans)
      exprSpans.push([exprStart, fieldEnd])
      i = fieldEnd
      litStart = i
      continue
    }
    if (c === "}" && text[i + 1] === "}") { i += 2; continue }
    i++
  }
  flushLiteral(i)
  return i
}

export function blankPyCommentsStrings(text) {
  const out = text.split("")
  const n = text.length
  let i = 0
  const blank = (from, to) => {
    for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " "
  }
  const restore = (from, to) => {
    for (let k = from; k < to; k++) out[k] = text[k]
  }
  while (i < n) {
    const c = text[i]
    if (c === "#") {
      let j = i
      while (j < n && text[j] !== "\n") j++
      blank(i, j)
      i = j
    } else if (c === '"' || c === "'") {
      let j = i
      let triple = false
      if (text.slice(i, i + 3) === c.repeat(3)) { triple = true; j = i + 3 }
      else j = i + 1
      const isF = pyFStringPrefixAt(text, i)
      if (isF) {
        // literal spans never overlap expression spans, so blanking alone keeps expressions visible
        const literalSpans = []
        j = scanPyFStringEnd(text, i, c, triple, [], literalSpans)
        for (const [s, e] of literalSpans) blank(s, e)
        i = j
        continue
      }
      while (j < n) {
        if (text[j] === "\\") j += 2
        else if (triple && text.slice(j, j + 3) === c.repeat(3)) { j += 3; break }
        else if (!triple && text[j] === c) { j++; break }
        else if (!triple && text[j] === "\n") break
        else j++
      }
      blank(i + (triple ? 3 : 1), Math.max(i + 1, j - (triple ? 3 : 1)))
      i = j
    } else i++
  }
  return out.join("")
}

function pyTripleLineStates(text) {
  const states = [false]
  const closeCols = new Map()
  let line = 0
  let lineStart = 0
  let startedInside = false
  let i = 0
  let triple = null
  while (i < text.length) {
    const c = text[i]
    if (c === "\n") {
      line++
      states[line] = triple !== null
      startedInside = triple !== null
      lineStart = i + 1
      i++
      continue
    }
    if (triple !== null) {
      if (c === "\\") i += 2
      else if (text.slice(i, i + 3) === triple) {
        // a line that opened inside the triple resumes real code after the closing delimiter: its suffix brackets count
        if (startedInside && !closeCols.has(line)) closeCols.set(line, i + 3 - lineStart)
        triple = null
        i += 3
      }
      else i++
      continue
    }
    if (c === "#") {
      while (i < text.length && text[i] !== "\n") i++
      continue
    }
    if (c === '"' || c === "'") {
      if (text.slice(i, i + 3) === c.repeat(3)) {
        triple = c.repeat(3)
        i += 3
        continue
      }
      i++
      while (i < text.length) {
        if (text[i] === "\\") i += 2
        else if (text[i] === c) { i++; break }
        else if (text[i] === "\n") break
        else i++
      }
      continue
    }
    i++
  }
  return { states, closeCols }
}

// blanked scan hides string contents in computed access it["only"], so the real modifier is re-read from original text
const MODIFIER_WORDS = new Set(["only", "skip", "todo", "fixme", "each", "concurrent", "sequential", "if", "skipIf", "runIf"])
// bracket modifier content is matched wide and validated as a constant expression from original text afterwards
const CALLEE_RE = /\b(describe|context|suite|it|specify|test|fit|ftest|fdescribe|xit|xdescribe|xtest)((?:\s*(?:\?\s*)?\.\s*(?:only|skip|todo|fixme|each|concurrent|sequential|if|skipIf|runIf)|\s*(?:\?\s*\.\s*)?\[[^\]\n]{0,160}\])*)\s*(?:\?\s*\.\s*)?\(/g
const FOCUSED_CALLEES = new Set(["fit", "ftest", "fdescribe"])

function parseModifiers(origModText) {
  const mods = []
  const re = /(?:\?\s*)?\.\s*([A-Za-z]+)|\[([^\]\n]*)\]/g
  let mm
  while ((mm = re.exec(origModText)) !== null) {
    if (mm[1] !== undefined) mods.push(mm[1])
    else {
      const v = evalConstStringExpr(mm[2])
      if (v !== null) mods.push(v)
    }
  }
  return mods
}

function lineNoAt(text, offset) {
  let line = 1
  for (let k = 0; k < offset; k++) if (text[k] === "\n") line++
  return line
}

function matchBalanced(scan, open, openCh, closeCh) {
  let depth = 0
  for (let i = open; i < scan.length; i++) {
    const c = scan[i]
    if (c === openCh) depth++
    else if (c === closeCh) {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

function firstStringArg(orig, start) {
  const s = orig.slice(start, start + 4096)
  const m = /^\s*(['"`])([^'"`]{0,200})/.exec(s)
  return m === null ? "" : m[2]
}

function splitTopLevelArgs(argsScan) {
  const parts = []
  let depth = 0
  let start = 0
  for (let i = 0; i < argsScan.length; i++) {
    const c = argsScan[i]
    if (c === "(" || c === "[" || c === "{") depth++
    else if (c === ")" || c === "]" || c === "}") depth = Math.max(0, depth - 1)
    else if (c === "," && depth === 0) {
      parts.push(argsScan.slice(start, i).trim())
      start = i + 1
    }
  }
  parts.push(argsScan.slice(start).trim())
  return parts.filter((part, idx) => part !== "" || idx < parts.length - 1)
}

// pending means provably bodyless lone data literals; composites like [fn][0] or null ?? fn degrade as unresolved
function looksLikeCallbackArg(arg) {
  const t = arg.trim()
  if (t === "") return false
  const end = dataOnlyEnd(t, 0)
  if (end === -1) return true
  return t.slice(end).trim() !== ""
}

// pending means provably bodyless: node:test executes todo/fixme callbacks, callbacks are executable
function pendingTestDeclaration(callee, modifiers, args) {
  return !args.some(looksLikeCallbackArg)
}

function topLevelCallbackPositions(argsScan) {
  let depth = 0
  let arrowAt = -1
  let fnAt = -1
  for (let i = 0; i < argsScan.length; i++) {
    const c = argsScan[i]
    if (c === "(" || c === "[" || c === "{") { depth++; continue }
    if (c === ")" || c === "]" || c === "}") { depth = Math.max(0, depth - 1); continue }
    if (depth !== 0) continue
    if (c === "=" && argsScan[i + 1] === ">") {
      arrowAt = i
      break
    }
    if (c === "f" && argsScan.slice(i, i + 8) === "function" && !/[\w$]/.test(argsScan[i - 1] ?? "") && !/[\w$]/.test(argsScan[i + 8] ?? "")) {
      fnAt = i
      break
    }
  }
  return { arrowAt, fnAt }
}

function globalThisPrefixBefore(scan, index) {
  let pos = index - 1
  while (pos >= 0 && /\s/.test(scan[pos])) pos--
  if (scan[pos] !== ".") return false
  pos--
  if (scan[pos] === "?") pos--
  while (pos >= 0 && /\s/.test(scan[pos])) pos--
  if (scan.slice(Math.max(0, pos - 9), pos + 1) !== "globalThis") return false
  return !/[\w$]/.test(scan[pos - 10] ?? "")
}

// Brace/paren-balanced per-block extraction over comment/string-blanked text; fail-soft per block.
export function extractJsBlocks(text) {
  const scan = blankJsCommentsStrings(text)
  const blocks = []
  let failed = 0
  CALLEE_RE.lastIndex = 0
  let m
  while ((m = CALLEE_RE.exec(scan)) !== null) {
    try {
      // member calls like regex.test(...) are never callees, but globalThis.it is the canonical globals binding
      if (scan[m.index - 1] === "." && !globalThisPrefixBefore(scan, m.index)) continue
      const callee = m[1]
      let openParen = m.index + m[0].length - 1
      const origModText = text.slice(m.index + m[1].length, openParen)
      const scanBracketCount = (m[2].match(/\[/g) ?? []).length
      const bracketMods = []
      let dynamicBracket = false
      for (const bm of origModText.matchAll(/\[([^\]\n]*)\]/g)) {
        const v = evalConstStringExpr(bm[1])
        if (v === null) { dynamicBracket = true; break }
        bracketMods.push(v)
      }
      // dynamic computed access is not statically resolvable; unknown constants are not test registrations
      if (dynamicBracket) continue
      if (bracketMods.length !== scanBracketCount || bracketMods.some((word) => !MODIFIER_WORDS.has(word))) continue
      const modifiers = parseModifiers(origModText)
      let closeParen = matchBalanced(scan, openParen, "(", ")")
      if (closeParen === -1) { failed++; continue }
      // .each(table)(name, fn) and conditional wrappers .if(cond)(name, fn) put the test args in a second paren group
      if (modifiers.some((mod) => ["each", "if", "skipIf", "runIf"].includes(mod))) {
        let next = closeParen + 1
        while (next < scan.length && /\s/.test(scan[next])) next++
        if (scan[next] === "(") {
          openParen = next
          closeParen = matchBalanced(scan, openParen, "(", ")")
          if (closeParen === -1) { failed++; continue }
        }
      }
      const argsScan = scan.slice(openParen + 1, closeParen)
      const args = splitTopLevelArgs(argsScan)
      const name = firstStringArg(text, openParen + 1)
      let bodyOpen = -1
      let bodyClose = -1
      const { arrowAt, fnAt } = topLevelCallbackPositions(argsScan)
      const fnPos = arrowAt !== -1 && (fnAt === -1 || arrowAt < fnAt) ? arrowAt : fnAt
      if (fnPos !== -1) {
        const braceRel = argsScan.indexOf("{", fnPos)
        if (braceRel !== -1) {
          bodyOpen = openParen + 1 + braceRel
          bodyClose = matchBalanced(scan, bodyOpen, "{", "}")
          if (bodyClose === -1) { failed++; continue }
        } else if (arrowAt !== -1) {
          // expression-body arrow: the body runs to the close of the callee call
          bodyOpen = openParen + 1 + arrowAt + 2
          bodyClose = closeParen
        }
      }
      const kind = callee === "describe" || callee === "context" || callee === "suite" || callee === "fdescribe" || callee === "xdescribe" ? "suite" : "test"
      const startLine = lineNoAt(text, m.index)
      const endLine = bodyClose === -1 ? lineNoAt(text, closeParen) : lineNoAt(text, bodyClose)
      const focused = FOCUSED_CALLEES.has(callee) || modifiers.includes("only")
      const bodyLines = []
      if (bodyOpen !== -1 && bodyClose !== -1 && bodyClose > bodyOpen) {
        const bodyText = text.slice(bodyOpen, bodyClose + 1)
        const bodyScan = scan.slice(bodyOpen, bodyClose + 1)
        const baseLine = lineNoAt(text, bodyOpen) - 1
        const origLines = bodyText.split("\n")
        const scanLines = bodyScan.split("\n")
        for (let li = 0; li < origLines.length; li++) {
          bodyLines.push({ lineNo: baseLine + li + 1, text: origLines[li], scan: scanLines[li] ?? "" })
        }
      }
      const extracted = bodyOpen !== -1 && bodyClose !== -1
      const pending = extracted !== true && pendingTestDeclaration(callee, modifiers, args)
      blocks.push({ kind, callee, modifiers, focused, name, startLine, endLine, bodyLines, bodyOpen, bodyClose, extracted, pending, unresolved: extracted !== true && pending !== true })
    } catch {
      failed++
    }
  }
  return { blocks, failed, lang: "js" }
}

const PY_DEF_RE = /^(\s*)(?:async\s+)?def\s+(test_\w+)\s*\(/
const PY_CLASS_RE = /^(\s*)class\s+(\w+)\b/
const PY_DECORATOR_RE = /^\s*@([\w.]+)/

function pyClassHeader(scan, start) {
  const parts = []
  let depth = 0
  for (let i = start; i < scan.length; i++) {
    const line = scan[i]
    parts.push(line)
    for (const c of line) {
      if (c === "(") depth++
      else if (c === ")") depth = Math.max(0, depth - 1)
      else if (c === ":" && depth === 0) return parts.join("\n")
    }
  }
  return parts.join("\n")
}

function pyBracketDelta(line) {
  let delta = 0
  for (const c of line) {
    if (c === "(" || c === "[" || c === "{") delta++
    else if (c === ")" || c === "]" || c === "}") delta--
  }
  return delta
}

function pyBackslashContinues(line) {
  return line.trimEnd().endsWith("\\")
}

export function extractPyBlocks(text) {
  const lines = text.replaceAll("\r\n", "\n").split("\n")
  const scan = blankPyCommentsStrings(text).split("\n")
  const { states: tripleLineStates, closeCols: tripleCloseCols } = pyTripleLineStates(text.replaceAll("\r\n", "\n"))
  const blocks = []
  let failed = 0
  let classStack = []
  const unittestDepthByClass = new Map()
  for (let i = 0; i < lines.length; i++) {
    try {
      const cm = PY_CLASS_RE.exec(scan[i])
      if (cm !== null) {
        const indent = cm[1].length
        const className = cm[2] ?? ""
        const header = pyClassHeader(scan, i)
        const bases = /\(([^)]*)\)/.exec(header)?.[1] ?? ""
        classStack = classStack.filter((c) => c.indent < indent)
        const baseNames = bases.split(",").map((base) => base.replace(/\s+/g, "")).filter((base) => base !== "")
        let unittestDepth = null
        if (baseNames.some((base) => base === "TestCase" || base === "unittest.TestCase")) unittestDepth = 0
        else if (baseNames.some((base) => unittestDepthByClass.get(base) === 0)) unittestDepth = 1
        if (unittestDepth !== null) unittestDepthByClass.set(className, unittestDepth)
        // recall beats precision: pytest Test*, one unittest subclass hop and *Tests naming all opt in
        if (className.startsWith("Test") || className.endsWith("Tests") || unittestDepth !== null) {
          classStack.push({ indent, line: i + 1 })
        }
        continue
      }
      const dm = PY_DEF_RE.exec(scan[i])
      if (dm === null) continue
      const indent = dm[1].length
      classStack = classStack.filter((c) => c.indent < indent)
      const inTestClass = classStack.length > 0
      if (indent > 0 && !inTestClass) continue
      const decorators = []
      for (let j = i - 1; j >= 0; j--) {
        const dec = PY_DECORATOR_RE.exec(lines[j])
        if (dec !== null) { decorators.unshift(dec[1]); continue }
        if (lines[j].trim() === "") continue
        break
      }
      let end = i + 1
      let bracketDepth = 0
      let backslashOpen = false
      while (end < lines.length) {
        const l = scan[end] ?? ""
        const inTriple = tripleLineStates[end] === true
        if (inTriple) {
          const closeCol = tripleCloseCols.get(end)
          if (closeCol !== undefined) {
            bracketDepth = Math.max(0, bracketDepth + pyBracketDelta(l.slice(closeCol)))
            backslashOpen = pyBackslashContinues(l)
          }
          end++
          continue
        }
        if (l.trim() === "") { end++; continue }
        const ind = l.length - l.trimStart().length
        if (!backslashOpen && bracketDepth === 0 && ind <= indent) break
        bracketDepth = Math.max(0, bracketDepth + pyBracketDelta(l))
        backslashOpen = pyBackslashContinues(l)
        end++
      }
      const bodyLines = []
      for (let k = i + 1; k < end; k++) {
        bodyLines.push({ lineNo: k + 1, text: lines[k], scan: scan[k] ?? "" })
      }
      blocks.push({
        kind: "test",
        callee: "def",
        modifiers: decorators,
        focused: false,
        name: dm[2],
        startLine: i + 1,
        endLine: end,
        bodyLines,
        decorators,
        extracted: true,
        hypothesis: decorators.some((d) => d === "given" || d.startsWith("hypothesis")),
      })
    } catch {
      failed++
    }
  }
  return { blocks, failed, lang: "py" }
}

export function extractTestBlocks(text, rel) {
  const norm = String(rel).replaceAll("\\", "/")
  try {
    if (PY_TEST_RE.test(norm)) return extractPyBlocks(text)
    return extractJsBlocks(text)
  } catch {
    return { blocks: [], failed: 1, lang: PY_TEST_RE.test(norm) ? "py" : "js" }
  }
}

// Framework hints come from the import head; consumers treat them as advisory metadata only.
export function frameworkHints(text, lang) {
  const hints = new Set()
  const head = text.slice(0, 4096)
  if (lang === "py") {
    if (/\bimport\s+pytest\b|\bfrom\s+pytest\b/.test(head)) hints.add("pytest")
    if (/\bimport\s+unittest\b/.test(head)) hints.add("unittest")
    if (/\bfrom\s+hypothesis\b/.test(head)) hints.add("hypothesis")
  } else {
    if (/vitest/.test(head)) hints.add("vitest")
    if (/\bjest\b|@jest\//.test(head)) hints.add("jest")
    if (/node:test/.test(head)) hints.add("node:test")
    if (/\bmocha\b/.test(head)) hints.add("mocha")
    if (/\bava\b/.test(head)) hints.add("ava")
  }
  return hints
}

const EXPECT_OPEN_RE = /(?<![\w$])expect\s*(?:\?\s*\.|\.\s*)?(?:\s*(?:soft|poll|element|unreachable)\s*(?:\?\s*\.|\.\s*)?)?\s*\(/
const JS_CHAIN_SEGMENT_RE = /^\s*(?:\?\s*\.|!\s*\.|\.)\s*([A-Za-z_$][\w$]*)/
const JS_CHAIN_CALL_RE = /^\s*(?:\?\s*\.\s*|!\s*)?\(/
const JS_MATCHER_RE = /^([A-Za-z_$][\w$]*)\s*\(/
// chai/sinon-chai assertion properties execute on access: a chain ending in one of them is invoked, not bare
const CHAI_PROPERTY_MATCHERS = new Set(["true", "false", "null", "undefined", "exist", "exists", "empty", "ok", "called", "calledOnce", "calledTwice", "calledThrice", "notCalled", "thrown", "extensible", "sealed", "frozen", "finite"])
// chai language-chain words carry no assertion semantics; scanning skips them to reach the terminal matcher
const CHAI_LANGUAGE_CHAIN = new Set(["to", "be", "been", "is", "and", "has", "have", "with", "that", "which", "at", "of", "same", "but", "does", "still", "also", "a", "an"])

function findParenClose(scanText, openIdx) {
  return matchBalanced(scanText, openIdx, "(", ")")
}

function memberAccessBefore(text, index) {
  let pos = index - 1
  while (pos >= 0 && /\s/.test(text[pos])) pos--
  if (text[pos] !== ".") return false
  // globalThis.expect is the canonical runner binding in globals mode, unlike obj.expect
  let start = pos - 1
  while (start >= 0 && /\s/.test(text[start])) start--
  const wordEnd = start + 1
  while (start >= 0 && /[\w$]/.test(text[start])) start--
  return text.slice(start + 1, wordEnd) !== "globalThis"
}

// Assert atoms are sliced from the original text: blanked strings would equate different literals.
export function findJsAsserts(block, scanFull, origFull = scanFull) {
  const asserts = []
  if (block.bodyOpen === -1 || block.bodyClose === -1) return asserts
  const bodyScan = scanFull.slice(block.bodyOpen, block.bodyClose + 1)
  const baseOffset = block.bodyOpen
  EXPECT_OPEN_RE.lastIndex = 0
  let m
  const re = new RegExp(EXPECT_OPEN_RE.source, "g")
  while ((m = re.exec(bodyScan)) !== null) {
    if (memberAccessBefore(bodyScan, m.index)) continue
    const openParen = baseOffset + m.index + m[0].length - 1
    const localOpen = m.index + m[0].length - 1
    const closeLocal = findParenClose(bodyScan, localOpen)
    if (closeLocal === -1) continue
    const expectArgScan = origFull.slice(baseOffset + localOpen + 1, baseOffset + closeLocal)
    // chain scanning consumes .name segments; a matcher counts only when invoked with (
    let pos = closeLocal + 1
    let invoked = false
    let terminal = null
    let terminalArgScan = null
    let chainEnd = pos
    let negated = false
    let lastSeg = null
    for (;;) {
      const seg = JS_CHAIN_SEGMENT_RE.exec(bodyScan.slice(pos, pos + 200))
      if (seg === null) break
      lastSeg = seg[1]
      if (seg[1] === "not") negated = true
      const nameStart = pos + seg[0].length - seg[1].length
      const afterName = nameStart + seg[1].length
      const callM = JS_CHAIN_CALL_RE.exec(bodyScan.slice(afterName, afterName + 32))
      if (callM !== null) {
        const callOpen = afterName + callM[0].length - 1
        const callClose = findParenClose(bodyScan, callOpen)
        if (callClose === -1) break
        terminal = seg[1]
        terminalArgScan = origFull.slice(baseOffset + callOpen + 1, baseOffset + callClose)
        invoked = true
        chainEnd = callClose + 1
        pos = chainEnd
        // a matcher invocation ends the assertion chain for our purposes
        if (!/^(?:not|resolves|rejects)$/.test(seg[1])) break
        continue
      }
      // property access continues modifier/language chains; chai assertion properties execute on access
      chainEnd = afterName
      pos = afterName
      if (/^(?:not|resolves|rejects)$/.test(seg[1])) continue
      if (CHAI_LANGUAGE_CHAIN.has(seg[1])) continue
      terminal = seg[1]
      invoked = CHAI_PROPERTY_MATCHERS.has(seg[1])
      break
    }
    const absStart = baseOffset + m.index
    const selfInvoking = /\bexpect\s*\.\s*unreachable\s*\($/.test(m[0])
    // bare means no matcher invocation; async modifiers assert for the caller, unlike .not/language chains
    asserts.push({
      kind: "expect",
      lineNo: lineNoAt(scanFull, absStart),
      invoked: invoked || selfInvoking,
      bare: selfInvoking !== true && invoked !== true && lastSeg !== "resolves" && lastSeg !== "rejects",
      negated,
      matcherName: terminal ?? (selfInvoking ? "unreachable" : null),
      expectArgScan: expectArgScan.trim(),
      matcherArgScan: (terminalArgScan ?? "").trim(),
      offset: absStart,
    })
  }
  // node:assert style calls
  const assertCallRe = /\bassert(?:\.(?:equal|strictEqual|deepEqual|deepStrictEqual|notEqual|notStrictEqual|notDeepEqual|notDeepStrictEqual|ok|ifError|doesNotThrow|doesNotReject|match|throws|rejects|fail))?\s*\(/g
  while ((m = assertCallRe.exec(bodyScan)) !== null) {
    asserts.push({ kind: "assert-call", lineNo: lineNoAt(scanFull, baseOffset + m.index), invoked: true, offset: baseOffset + m.index, argsScan: sliceCallArgs(bodyScan, m.index + m[0].length - 1) })
  }
  // ava-style t.is / t.deepEqual / t.truthy
  const avaRe = /\bt\.(?:is|deepEqual|truthy|falsy|true|false|throws|not|regex)\s*\(/g
  while ((m = avaRe.exec(bodyScan)) !== null) {
    asserts.push({ kind: "ava", lineNo: lineNoAt(scanFull, baseOffset + m.index), invoked: true, offset: baseOffset + m.index })
  }
  asserts.sort((a, b) => a.offset - b.offset)
  return asserts
}

function sliceCallArgs(scanText, openIdx) {
  const close = findParenClose(scanText, openIdx)
  return close === -1 ? "" : scanText.slice(openIdx + 1, close)
}

export function findPyAsserts(block) {
  const asserts = []
  for (const line of block.bodyLines) {
    const scan = line.scan
    if (/^\s*assert\s+\S/.test(scan)) {
      asserts.push({ kind: "py-assert", lineNo: line.lineNo, scan: scan.trim(), text: line.text.trim() })
    }
    if (/\bself\.assert[A-Z]\w*\s*\(/.test(scan)) {
      asserts.push({ kind: "unittest", lineNo: line.lineNo, scan: scan.trim(), text: line.text.trim() })
    }
    if (/\bpytest\.raises\s*\(/.test(scan) || /\bwith\s+raises\s*\(/.test(scan)) {
      asserts.push({ kind: "pytest-raises", lineNo: line.lineNo, scan: scan.trim(), text: line.text.trim() })
    }
    // pytest.warns/deprecated_call context managers fail when the warning never fires: they are assertions
    if (/\bpytest\s*\.\s*(?:warns|deprecated_call)\s*\(/.test(scan) || /\bwith\s+warns\s*\(/.test(scan)) {
      asserts.push({ kind: "pytest-warns", lineNo: line.lineNo, scan: scan.trim(), text: line.text.trim() })
    }
  }
  return asserts
}

// Tautology compares exact source atoms because whitespace normalization inside literals would equate different values.
export function sameAtom(a, b) {
  const na = a.trim()
  const nb = b.trim()
  if (na === "" || nb === "" || na !== nb) return false
  if (/^(?:true|false|null|undefined|\d+(?:\.\d+)?|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|[A-Za-z_$][\w$]*)$/.test(na)) return true
  return false
}

export function firstArg(argsScan) {
  let depth = 0
  for (let i = 0; i < argsScan.length; i++) {
    const c = argsScan[i]
    if (c === "(" || c === "[" || c === "{") depth++
    else if (c === ")" || c === "]" || c === "}") depth--
    else if (c === "," && depth === 0) return argsScan.slice(0, i).trim()
  }
  return argsScan.trim()
}

export const SNAPSHOT_MATCHERS = new Set(["toMatchSnapshot", "toMatchInlineSnapshot", "toThrowErrorMatchingSnapshot", "toMatchFileSnapshot", "toMatchImageSnapshot", "toMatchSpecificSnapshot"])

// Subject derivation is naming-convention heuristic and returns null when the file carries no subject.
export function subjectOfTestFile(rel) {
  const base = String(rel).replaceAll("\\", "/").split("/").pop() ?? ""
  let m = /^([^.]+)\.(?:test|spec)\.[^.]+$/i.exec(base)
  if (m !== null) return m[1]
  m = /^test_([^.]+)\.py$/i.exec(base)
  if (m !== null) return m[1]
  m = /^([^.]+?)_test\.py$/i.exec(base)
  if (m !== null) return m[1]
  return null
}

function readQuotedLiteral(text, start) {
  const quote = text[start]
  if (quote !== '"' && quote !== "'" && quote !== "`") return null
  let j = start + 1
  while (j < text.length) {
    if (text[j] === "\\") j += 2
    else if (text[j] === quote) return text.slice(start + 1, j)
    else if (quote !== "`" && text[j] === "\n") return null
    else j++
  }
  return null
}

// Mock calls are discovered on blanked text so commented-out mocks cannot fire; targets are re-read from original offsets.
export function findJsModuleMocks(text) {
  const mocks = []
  const scan = blankJsCommentsStrings(text)
  const re = /\b(?:vi|jest)\s*\.\s*mock\s*\(\s*(['"`])/g
  let m
  while ((m = re.exec(scan)) !== null) {
    const quoteAt = m.index + m[0].length - 1
    const target = readQuotedLiteral(text, quoteAt)
    if (target === null || !target.startsWith(".")) continue
    const base = target.split("/").filter((s) => s !== "" && s !== "." && s !== "..").pop() ?? ""
    mocks.push({ target, basename: base.replace(/\.(?:[cm]?[jt]sx?)$/i, ""), lineNo: lineNoAt(text, m.index), offset: m.index })
  }
  return mocks
}

export function findPyModulePatches(text) {
  const patches = []
  const scan = blankPyCommentsStrings(text)
  const re = /\b(?:mock\s*\.\s*)?patch(?:\s*\.\s*object)?\s*\(\s*(['"])/g
  let m
  while ((m = re.exec(scan)) !== null) {
    const quoteAt = m.index + m[0].length - 1
    const target = readQuotedLiteral(text, quoteAt)
    if (target === null) continue
    patches.push({ target, head: target.split(".")[0] ?? "", lineNo: lineNoAt(text, m.index), offset: m.index })
  }
  return patches
}
