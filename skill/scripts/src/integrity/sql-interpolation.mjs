import { makeLineIndex } from "./go-log-continue.mjs"

// bare keyword matching without SQL structure false-fires on error prose ("Failed to update system prompt")
const VERB_AT_START_RE = /^\s*(SELECT|INSERT|UPDATE|DELETE)\b/i
const UPPER_VERB_RE = /(?:^|[\s(])(SELECT|INSERT|UPDATE|DELETE)\b/
const STRUCT_ANY_RE = /\b(FROM|INTO|SET|VALUES|WHERE|JOIN|RETURNING)\b/i
const STRUCT_UPPER_RE = /\b(FROM|INTO|SET|VALUES|WHERE|JOIN|RETURNING)\b/

// placeholders mean the author knows binding; `%s` is Python-style, no JS binding; `:` needs a separator; `@` = mssql
const PLACEHOLDER_RES = [
  /\?\?/,
  /\?/,
  /\$\d/,
  /(?:^|[\s=(,]):[A-Za-z_]\w*/,
  /(?:^|[^\w$])@[A-Za-z0-9_]/,
]

// safe wrap = a call whose final callee segment starts with escape/quote/sanitize so unescape/desanitize/bare reads never count; encodeURI and sql./Sql. access removed (whitelisted sql.raw)
const SAFE_CALL_RE = /(?:^|[^\w$.])(?:[A-Za-z_$][\w$]*\.)*(?:escape|quote|sanitize)[\w$]*\s*\(/

// `.sql` property read references a pre-built fragment object
const SQL_FRAGMENT_RE = /\.sql\b(?!\s*\()/

// raw/unsafe callee segments inject unbound text even inside a parameterizing tagged template (Prisma.raw, sql.raw)
const RAW_CALL_RE = /(?:^|[^\w$.])(?:[A-Za-z_$][\w$]*\.)*(?:raw|unsafe)\s*\(/

// formatting tags do not parameterize — interpolation through them is plain string interpolation
const NON_PARAMETERIZING_TAGS = new Set(["dedent", "outdent", "stripIndent", "stripIndents", "identity"])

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

// final tag segment decides the parameterizing policy; TS type args `f<T>` end in `>` and are skipped to the `<` first
function readTagSegment(text, j) {
  let end = j
  if (text[j] === ">") {
    let depth = 0
    while (j >= 0) {
      if (text[j] === ">") depth++
      else if (text[j] === "<") {
        depth--
        if (depth === 0) break
      }
      j--
    }
    j--
    while (j >= 0 && /\s/.test(text[j])) j--
  }
  if (j < 0 || !/[A-Za-z0-9_$.)\]]/.test(text[j])) return null
  end = j
  while (j >= 0 && /[\w$.]/.test(text[j])) j--
  const chain = text.slice(j + 1, end + 1)
  const seg = chain.split(".").filter(Boolean).pop()
  return seg || null
}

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
      // `>` evidence is type-argument syntax only — an arrow body `=> \`...\`` is not a tagged template
      const arrowClose = text[j] === ">" && text[j - 1] === "="
      const tagged = j >= 0 && !arrowClose && /[A-Za-z0-9_$.)\]>]/.test(text[j])
      const tagSegment = tagged ? readTagSegment(text, j) : null
      const tpl = scanTemplate(text, i)
      templates.push({ start: i, end: tpl.end, tagged, tagSegment, staticParts: tpl.staticParts, interps: tpl.interps })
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

// SQL comments stripped before placeholder tests; markers inside string literals misread — lexer approximation
function stripSqlComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ")
}

function isWrapped(expr) {
  return SAFE_CALL_RE.test(expr) || SQL_FRAGMENT_RE.test(expr)
}

function nextNonSpace(text, pos) {
  let k = pos
  while (k < text.length && /\s/.test(text[k])) k++
  return text[k]
}

export function analyzeSqlInterpolation(lines) {
  const text = lines.join("\n")
  const { lineOf } = makeLineIndex(text)
  const hits = new Map()
  for (const tpl of scanJsTemplates(text)) {
    if (tpl.interps.length === 0) continue
    const staticText = stripSqlComments(tpl.staticParts.join(""))
    if (!looksLikeSqlDml(staticText)) continue
    const anchorEnd = lineOf(tpl.end)
    if (tpl.tagged && !NON_PARAMETERIZING_TAGS.has(tpl.tagSegment)) {
      // unknown tags trusted as parameterizing (documented recall hole); raw/unsafe interpolations bypass binding
      if (tpl.interps.some((expr) => RAW_CALL_RE.test(expr))) {
        hits.set(lineOf(tpl.start), {
          endIdx: anchorEnd,
          reason:
            "raw/unsafe fragment inside a tagged SQL template bypasses parameter binding — bind the value or validate it against an allowlist",
        })
      }
      continue
    }
    if (PLACEHOLDER_RES.some((re) => re.test(staticText))) continue
    if (tpl.interps.every((expr) => isWrapped(expr) && !RAW_CALL_RE.test(expr))) continue
    // comma+argument = query+params shape (knex.raw); comma before a close bracket = one-argument call artifact
    let tail = tpl.end
    while (tail < text.length && /\s/.test(text[tail])) tail++
    if (text[tail] === "," && nextNonSpace(text, tail + 1) !== ")" && nextNonSpace(text, tail + 1) !== "]" && nextNonSpace(text, tail + 1) !== "}") continue
    hits.set(lineOf(tpl.start), {
      endIdx: anchorEnd,
      reason: "interpolated SQL literal has no parameter placeholders and no escaping — use bound parameters or a tagged sql`` template",
    })
  }
  return hits
}
