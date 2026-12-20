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

// whole-expression contract: the interpolation result must BE the escape call, not merely contain one — `id + escape(x)` and ternaries do not sanitize the interpolated value
const SAFE_CALLEE_RE = /^\s*(?:[A-Za-z_$][\w$]*\s*(?:\?\.)?\s*\.\s*)*(?:escape|quote|sanitize)[\w$]*\s*(?:\?\.)?\s*\(/
const SAFE_COMPUTED_CALLEE_RE = /^\s*(?:[A-Za-z_$][\w$]*\s*(?:\?\.)?\s*\.\s*)*[A-Za-z_$][\w$]*\s*\[\s*["'](?:escape|quote|sanitize)[\w$]*["']\s*\]\s*(?:\?\.)?\s*\(/

// `.sql` property read references a pre-built fragment object; whole-expression only
const SQL_FRAGMENT_RE = /^\s*(?:[A-Za-z_$][\w$]*\s*\.\s*)+sql\s*$/

// raw/unsafe callees inject unbound text even in tagged templates; one raw fragment poisons the interpolation
const RAW_CALL_RE = /(?:^|[^\w$.])(?:[A-Za-z_$][\w$]*\s*(?:\?\.)?\s*\.\s*)*(?:raw|unsafe)\s*(?:\?\.)?\s*\(/

// formatting tags do not parameterize — interpolation through them is plain string interpolation; String.raw is a built-in that never binds, so a `raw` final segment is never a parameterizing tag either
const NON_PARAMETERIZING_TAGS = new Set(["dedent", "outdent", "stripIndent", "stripIndents", "identity", "oneLine", "stripMargin", "raw"])

// a keyword before the backtick is never a tag: `return \`SELECT...\`` is an untagged template returned from a function, not a tagged template tagged "return"
const JS_KEYWORD_NOT_TAG = new Set([
  "return", "throw", "yield", "await", "typeof", "instanceof", "in", "of", "new", "delete", "void", "case", "else", "do",
])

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
  return { seg: seg || null, chain }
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
      let tagged = j >= 0 && !arrowClose && /[A-Za-z0-9_$.)\]>]/.test(text[j])
      const tagInfo = tagged ? readTagSegment(text, j) : null
      // a bare keyword (`return`, `throw`, `typeof`…) before the backtick is never a tag — member chains like `conn.return` are contrived and accepted as residual
      if (tagInfo && !tagInfo.chain.includes(".") && tagInfo.seg !== null && JS_KEYWORD_NOT_TAG.has(tagInfo.seg)) tagged = false
      const tagSegment = tagged && tagInfo ? tagInfo.seg : null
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

// string-literal-aware SQL lexer: `--`/`/*` inside a string literal are data, not comments; PG/mssql block comments nest; literal contents are blanked so `'error :name'` or `'$1 coupon'` text never reads as a binding placeholder — a placeholder inside quotes would be literal text, never a binding
function stripSqlNoise(s) {
  let out = ""
  let i = 0
  while (i < s.length) {
    const ch = s[i]
    if (ch === "'" || ch === '"' || ch === "`") {
      out += ch
      i++
      while (i < s.length) {
        if (s[i] === ch) {
          if (s[i + 1] === ch) {
            i += 2
            continue
          }
          out += ch
          i++
          break
        }
        if (ch === "'" && s[i] === "\\") {
          i += 2
          continue
        }
        i++
      }
      continue
    }
    if (ch === "-" && s[i + 1] === "-") {
      const nl = s.indexOf("\n", i)
      i = nl === -1 ? s.length : nl
      out += " "
      continue
    }
    if (ch === "/" && s[i + 1] === "*") {
      let depth = 1
      i += 2
      while (i < s.length && depth > 0) {
        if (s[i] === "/" && s[i + 1] === "*") {
          depth++
          i += 2
        } else if (s[i] === "*" && s[i + 1] === "/") {
          depth--
          i += 2
        } else {
          i++
        }
      }
      out += " "
      continue
    }
    out += ch
    i++
  }
  return out
}

// comments stripped before callee analysis so `id /* escape(x) */` carries zero runtime effect and `sql.raw/*c*/(` cannot hide behind interleaving; regex literals containing `//` misread — documented residual
function stripJsComments(expr) {
  let out = ""
  let i = 0
  while (i < expr.length) {
    const ch = expr[i]
    if (ch === "/" && expr[i + 1] === "/") {
      const nl = expr.indexOf("\n", i)
      i = nl === -1 ? expr.length : nl
      out += " "
      continue
    }
    if (ch === "/" && expr[i + 1] === "*") {
      const close = expr.indexOf("*/", i + 2)
      i = close === -1 ? expr.length : close + 2
      out += " "
      continue
    }
    if (ch === "'" || ch === '"') {
      const end = skipQuoted(expr, i)
      out += expr.slice(i, end)
      i = end
      continue
    }
    if (ch === "`") {
      const end = scanTemplate(expr, i).end
      out += expr.slice(i, end)
      i = end
      continue
    }
    out += ch
    i++
  }
  return out
}

// paren-balanced scan over a comment-stripped expression; quotes and nested templates skipped so a `)` inside them never closes early
function matchParen(text, open) {
  let i = open + 1
  let depth = 1
  while (i < text.length) {
    const ch = text[i]
    if (ch === "'" || ch === '"') {
      i = skipQuoted(text, i)
      continue
    }
    if (ch === "`") {
      i = scanTemplate(text, i).end
      continue
    }
    if (ch === "(") depth++
    else if (ch === ")") {
      depth--
      if (depth === 0) return i + 1
    }
    i++
  }
  return i
}

function isEscapeCall(expr) {
  const m = SAFE_CALLEE_RE.exec(expr) ?? SAFE_COMPUTED_CALLEE_RE.exec(expr)
  if (!m) return false
  const close = matchParen(expr, m[0].length - 1)
  return expr.slice(close).trim() === "" || expr.slice(close).trim() === ";"
}

function isWrapped(expr) {
  return isEscapeCall(expr) || SQL_FRAGMENT_RE.test(expr)
}

function nextNonSpaceOrComment(text, pos) {
  let k = pos
  for (;;) {
    while (k < text.length && /\s/.test(text[k])) k++
    if (text[k] === "/" && text[k + 1] === "/") {
      k = skipLineComment(text, k)
      continue
    }
    if (text[k] === "/" && text[k + 1] === "*") {
      k = skipBlockComment(text, k)
      continue
    }
    return text[k]
  }
}

export function analyzeSqlInterpolation(lines) {
  const text = lines.join("\n")
  const { lineOf } = makeLineIndex(text)
  const hits = new Map()
  for (const tpl of scanJsTemplates(text)) {
    if (tpl.interps.length === 0) continue
    const staticText = stripSqlNoise(tpl.staticParts.join(""))
    if (!looksLikeSqlDml(staticText)) continue
    const anchorEnd = lineOf(tpl.end)
    const exprs = tpl.interps.map((expr) => stripJsComments(expr))
    if (tpl.tagged && !NON_PARAMETERIZING_TAGS.has(tpl.tagSegment)) {
      // unknown tags trusted as parameterizing; recall hole documented, census was dominated by return-misread-as-tag
      if (exprs.some((expr) => RAW_CALL_RE.test(expr))) {
        hits.set(lineOf(tpl.start), {
          endIdx: anchorEnd,
          reason:
            "raw/unsafe fragment inside a tagged SQL template bypasses parameter binding — bind the value or validate it against an allowlist",
        })
      }
      continue
    }
    if (PLACEHOLDER_RES.some((re) => re.test(staticText))) continue
    if (exprs.every((expr) => isWrapped(expr) && !RAW_CALL_RE.test(expr))) continue
    // comma+argument = query+params shape (knex.raw); comma before a close bracket = one-argument call artifact — comments between comma and closer cannot re-legitimize it
    let tail = tpl.end
    while (tail < text.length && /\s/.test(text[tail])) tail++
    const afterComma = nextNonSpaceOrComment(text, tail + 1)
    if (text[tail] === "," && afterComma !== ")" && afterComma !== "]" && afterComma !== "}") continue
    hits.set(lineOf(tpl.start), {
      endIdx: anchorEnd,
      reason: "interpolated SQL literal has no parameter placeholders and no escaping — use bound parameters or a tagged sql`` template",
    })
  }
  return hits
}
