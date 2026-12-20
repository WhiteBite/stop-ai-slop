import { makeLineIndex } from "./go-log-continue.mjs"

// bare keyword matching without SQL structure false-fires on error prose ("Failed to update system prompt")
const VERB_AT_START_RE = /^\s*(SELECT|INSERT|UPDATE|DELETE)\b/i
const UPPER_VERB_RE = /(?:^|[\s(])(SELECT|INSERT|UPDATE|DELETE)\b/
const STRUCT_ANY_RE = /\b(FROM|INTO|SET|VALUES|WHERE|JOIN|RETURNING)\b/i
const STRUCT_UPPER_RE = /\b(FROM|INTO|SET|VALUES|WHERE|JOIN|RETURNING)\b/

// placeholder coexistence means the author knows binding — the interpolation is fragment/identifier shaped
const PLACEHOLDER_RE = /\?\?|\?|%s|\$\d|:\w+/

// escape/quote wrapping or .sql fragment references make every interpolation structurally necessary
const WRAP_RE = /escape|quote|sanitize|identifier|encodeURI|Sql\.|sql\.|\.sql\b/

function skipLineComment(text, pos) {
  const nl = text.indexOf("\n", pos)
  return nl === -1 ? text.length : nl
}

function skipBlockComment(text, pos) {
  const close = text.indexOf("*/", pos + 2)
  return close === -1 ? text.length : close + 2
}

function skipQuoted(text, pos) {
  const q = text[pos]
  let i = pos + 1
  while (i < text.length) {
    const ch = text[i]
    if (ch === "\\") {
      i += 2
      continue
    }
    if (ch === q) return i + 1
    if (ch === "\n") return i
    i++
  }
  return i
}

function skipRegex(text, pos) {
  let i = pos + 1
  let inClass = false
  while (i < text.length) {
    const ch = text[i]
    if (ch === "\\") {
      i += 2
      continue
    }
    if (ch === "\n") return i
    if (ch === "[") inClass = true
    else if (ch === "]") inClass = false
    else if (ch === "/" && !inClass) {
      i++
      while (i < text.length && /[a-z]/.test(text[i])) i++
      return i
    }
    i++
  }
  return i
}

// brace-balanced scan: interpolations like ${this.escapePath(table,\n)} span lines with nested parens — regex [^}]+ cannot do this
function skipBalanced(text, open) {
  let i = open + 1
  let depth = 1
  while (i < text.length) {
    const ch = text[i]
    if (ch === "/" && text[i + 1] === "/") {
      i = skipLineComment(text, i)
      continue
    }
    if (ch === "/" && text[i + 1] === "*") {
      i = skipBlockComment(text, i)
      continue
    }
    if (ch === "'" || ch === '"') {
      i = skipQuoted(text, i)
      continue
    }
    if (ch === "`") {
      i = scanTemplate(text, i).end
      continue
    }
    if (ch === "{") depth++
    else if (ch === "}") {
      depth--
      if (depth === 0) return i + 1
    }
    i++
  }
  return i
}

function scanTemplate(text, pos) {
  let i = pos + 1
  let cur = ""
  const staticParts = []
  const interps = []
  while (i < text.length) {
    const ch = text[i]
    if (ch === "\\") {
      cur += text.slice(i, i + 2)
      i += 2
      continue
    }
    if (ch === "`") {
      staticParts.push(cur)
      return { end: i + 1, staticParts, interps }
    }
    if (ch === "$" && text[i + 1] === "{") {
      staticParts.push(cur)
      cur = ""
      const close = skipBalanced(text, i + 1)
      interps.push(text.slice(i + 2, close - 1))
      i = close
      continue
    }
    cur += ch
    i++
  }
  staticParts.push(cur)
  return { end: i, staticParts, interps }
}

// a template directly following an identifier/call expression is a tagged template by JS grammar — parameterized
export function scanJsTemplates(text) {
  const templates = []
  let i = 0
  let prev = ""
  while (i < text.length) {
    const ch = text[i]
    if (/\s/.test(ch)) {
      i++
      continue
    }
    if (ch === "/" && text[i + 1] === "/") {
      i = skipLineComment(text, i)
      continue
    }
    if (ch === "/" && text[i + 1] === "*") {
      i = skipBlockComment(text, i)
      continue
    }
    if (ch === "'" || ch === '"') {
      i = skipQuoted(text, i)
      prev = ch
      continue
    }
    if (ch === "`") {
      let j = i - 1
      while (j >= 0 && /\s/.test(text[j])) j--
      const tagged = j >= 0 && /[A-Za-z0-9_$.)\]]/.test(text[j])
      const tpl = scanTemplate(text, i)
      templates.push({ start: i, end: tpl.end, tagged, staticParts: tpl.staticParts, interps: tpl.interps })
      i = tpl.end
      prev = "`"
      continue
    }
    if (ch === "/") {
      // division after a value-producing token, regex otherwise — misreads are a documented recall/precision residual
      if (/[A-Za-z0-9_$)\]]/.test(prev)) {
        prev = "/"
        i++
        continue
      }
      i = skipRegex(text, i)
      prev = "/"
      continue
    }
    prev = ch
    i++
  }
  return templates
}

export function looksLikeSqlDml(staticText) {
  // even an uppercase leading verb is prose without SQL structure: "UPDATE failed for X" is an error message
  if (VERB_AT_START_RE.test(staticText)) return STRUCT_ANY_RE.test(staticText)
  return UPPER_VERB_RE.test(staticText) && STRUCT_UPPER_RE.test(staticText)
}

export function analyzeSqlInterpolation(lines) {
  const text = lines.join("\n")
  const { lineOf } = makeLineIndex(text)
  const hits = new Map()
  for (const tpl of scanJsTemplates(text)) {
    if (tpl.tagged || tpl.interps.length === 0) continue
    const staticText = tpl.staticParts.join("")
    if (!looksLikeSqlDml(staticText)) continue
    if (PLACEHOLDER_RE.test(staticText)) continue
    if (tpl.interps.every((expr) => WRAP_RE.test(expr))) continue
    // a trailing comma makes the literal one of several call arguments — the query+params shape (knex.raw)
    let tail = tpl.end
    while (tail < text.length && /\s/.test(text[tail])) tail++
    if (text[tail] === ",") continue
    hits.set(
      lineOf(tpl.start),
      "interpolated SQL literal has no parameter placeholders and no escaping — use bound parameters or a tagged sql`` template",
    )
  }
  return hits
}
