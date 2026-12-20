import { lineDirectiveSuppresses } from "../shared/suppression.mjs"
import { fileWideDirective } from "./friction.mjs"

// mirrors GHA_WORKFLOW_RE in integrity/trust.mjs; duplicated so the infra layer stays self-contained
const GHA_WORKFLOW_PATH_RE = /(?:^|\/)\.github\/workflows\/[^/]+\.ya?ml$/i

export function isGhaWorkflowPath(rel) {
  return GHA_WORKFLOW_PATH_RE.test(String(rel).replaceAll("\\", "/"))
}

const RULE_ID = "infra/gha-template-injection"

// untrusted leaves per actionlint expr_insecure.go + GitHub security docs, extended beyond upstream (workflow_run.*, label.name); safe leaves (.sha/.number/.id/.author_association) never match because only dangerous leaves are listed; body/title/message and author/committer email+name are generic leaf rules because object filters can interpose `*` segments anywhere
const UNTRUSTED_RES = [
  /\bgithub\.head_ref\b/i,
  /\bgithub\.event(?:\.[\w*]+)*\.(?:body|title|message)\b/i,
  /\bgithub\.event(?:\.[\w*]+)*\.(?:author|committer)\.(?:email|name)\b/i,
  /\bgithub\.event\.pull_request(?:\.[\w*]+)*\.head\.(?:ref|label)\b/i,
  /\bgithub\.event\.pull_request(?:\.[\w*]+)*\.head\.repo\.default_branch\b/i,
  /\bgithub\.event\.pages(?:\.[\w*]+)*\.page_name\b/i,
  /\bgithub\.event\.workflow_run(?:\.[\w*]+)*\.(?:head_branch|display_title)\b/i,
  /\bgithub\.event(?:\.[\w*]+)*\.label(?:\.[\w*]+)*\.name\b/i,
]

// bracket access and `[*]` normalize to dotted form; whitespace around dots is insignificant in expression syntax, literals are masked before collapsing so their content is never rewritten
const normalizeExpr = (expr) => {
  const bracketed = expr
    .replace(/\s*\[\s*'([\w*-]+)'\s*\]/g, ".$1")
    .replace(/\s*\[\s*"([\w*-]+)"\s*\]/g, ".$1")
    .replace(/\s*\[\s*(\d+)\s*\]/g, ".$1")
    .replace(/\s*\[\s*\*\s*\]/g, ".*")
  // same-length blank filler keeps offsets stable while hiding literal content from path regexes and the paren balancer
  const masked = bracketed.replace(/'(?:[^']|'')*'|"(?:[^"\\]|\\.)*"/g, (m) => " ".repeat(m.length))
  return masked.replace(/\s*\.\s*/g, ".")
}

const SAFE_CALL_RE = /\b(?:contains|startsWith|endsWith)\s*\(/g

// contains/startsWith/endsWith return booleans so untrusted bytes inside them never become shell syntax (actionlint parity); comparisons stay flagged as documented conservatism
function blankSafeCalls(norm) {
  const chars = [...norm]
  for (const m of norm.matchAll(SAFE_CALL_RE)) {
    let depth = 0
    let end = norm.length - 1
    for (let i = m.index + m[0].length - 1; i < norm.length; i++) {
      if (norm[i] === "(") depth++
      else if (norm[i] === ")") {
        depth--
        if (depth === 0) {
          end = i
          break
        }
      }
    }
    for (let i = m.index; i <= end; i++) chars[i] = " "
  }
  return chars.join("")
}

export const exprIsUntrusted = (expr) => {
  const norm = normalizeExpr(expr)
  if (!UNTRUSTED_RES.some((re) => re.test(norm))) return false
  return UNTRUSTED_RES.some((re) => re.test(blankSafeCalls(norm)))
}

// bare-key sink match is an intentional overapproximation: with-inputs named run/script are real execution sinks
const SINK_KEY_RE = /^(\s*)(?:-\s+)?(run|script)\s*:\s*(.*)$/
const BLOCK_SCALAR_RE = /^[|>]/

// lines inside any block scalar are data, not keys: embedded YAML-looking text in a non-sink scalar cannot open a sink
const BLOCK_OPENER_RE = /^(\s*)(?:-\s+)?[^\s#][^:]*?:\s*[|>][+-]?\d*\s*(?:#.*)?$/

function blockScalarMask(lines) {
  const masked = new Array(lines.length).fill(false)
  let regionIndent = -1
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? ""
    const trimmed = raw.trim()
    if (regionIndent !== -1) {
      if (trimmed === "") {
        masked[i] = true
        continue
      }
      const indent = raw.length - raw.trimStart().length
      if (indent > regionIndent) {
        masked[i] = true
        continue
      }
      regionIndent = -1
    }
    const m = BLOCK_OPENER_RE.exec(raw)
    if (m !== null) regionIndent = m[1].length
  }
  return masked
}

// a `#` at scalar start or after whitespace is a YAML comment, not scalar content, so comment-only expressions are never interpolated; block-scalar `#` lines stay scanned (shell content), and shell quotes do not protect `#` in plain scalars
function stripInlineComment(s) {
  const t = s.trimStart()
  if (t.startsWith('"') || t.startsWith("'")) {
    const q = t[0]
    for (let i = 1; i < t.length; i++) {
      if (t[i] === "\\" && q === '"') {
        i++
        continue
      }
      if (t[i] === q) {
        if (q === "'" && t[i + 1] === "'") {
          i++
          continue
        }
        return t.slice(0, i + 1)
      }
    }
    return t
  }
  for (let i = 0; i < t.length; i++) {
    if (t[i] === "#" && (i === 0 || /\s/.test(t[i - 1]))) return t.slice(0, i)
  }
  return t
}

// yields the content lines of one sink value: inline scalar or indentation-tracked block scalar
function collectSinkBlock(lines, keyIdx, keyIndent, inline) {
  if (inline !== "" && !BLOCK_SCALAR_RE.test(inline.trimStart())) {
    return [{ lineNo: keyIdx + 1, text: stripInlineComment(inline) }]
  }
  const out = []
  // YAML block scalars end at the first non-blank line indented less than the scalar body, not at the key indent
  let contentIndent = -1
  for (let i = keyIdx + 1; i < lines.length; i++) {
    const raw = lines[i] ?? ""
    if (raw.trim() === "") {
      out.push({ lineNo: i + 1, text: "" })
      continue
    }
    const indent = raw.length - raw.trimStart().length
    if (indent <= keyIndent) break
    if (contentIndent === -1) contentIndent = indent
    if (indent < contentIndent) break
    out.push({ lineNo: i + 1, text: raw })
  }
  return out
}

const EXPR_RE = /\$\{\{([\s\S]*?)\}\}/g

// joins block lines once so expressions spanning newlines still match; positions map back through line offsets
function expressionsInBlock(block) {
  const joined = block.map((l) => l.text).join("\n")
  const starts = []
  let cursor = 0
  for (const l of block) {
    starts.push(cursor)
    cursor += l.text.length + 1
  }
  const out = []
  for (const m of joined.matchAll(EXPR_RE)) {
    let lineIdx = 0
    for (let i = 0; i < starts.length; i++) {
      if (starts[i] <= m.index) lineIdx = i
      else break
    }
    out.push({ expr: m[1], lineNo: block[lineIdx].lineNo, lineIndex: lineIdx })
  }
  return out
}

export function checkGhaTemplateInjection(rel, text, opts = {}) {
  const normRel = String(rel).replaceAll("\\", "/")
  const lines = text.replaceAll("\r\n", "\n").replace(/^\uFEFF/, "").split("\n")
  const onlyLines = opts.onlyLines instanceof Set ? opts.onlyLines : null
  const diffMode = onlyLines !== null
  const fileWide = fileWideDirective(lines, RULE_ID, diffMode)
  const masked = blockScalarMask(lines)
  const findings = []
  const seen = new Set()
  for (let i = 0; i < lines.length; i++) {
    if (masked[i]) continue
    const raw = lines[i] ?? ""
    const km = SINK_KEY_RE.exec(raw)
    if (km === null) continue
    const keyIndent = km[1].length
    const block = collectSinkBlock(lines, i, keyIndent, km[3])
    for (const x of expressionsInBlock(block)) {
      if (!exprIsUntrusted(x.expr)) continue
      const lineNo = x.lineNo
      if (onlyLines !== null && !onlyLines.has(lineNo)) continue
      const lineIdx = lineNo - 1
      if (lineDirectiveSuppresses(lines, lineIdx, fileWide, diffMode, RULE_ID)) continue
      const key = `${lineNo}`
      if (seen.has(key)) continue
      seen.add(key)
      findings.push({
        rel: normRel,
        rule: RULE_ID,
        severity: "warning",
        lineNo,
        lines: [lines[lineIdx] ?? ""],
        reason: "untrusted input interpolated into a run/script block (template injection; evaluate via env vars instead)",
      })
    }
  }
  return findings
}
