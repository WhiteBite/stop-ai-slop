import { directiveSuppresses, layeredDirectiveCoverage, lineDirectiveSuppresses } from "../shared/suppression.mjs"

// mirrors GHA_WORKFLOW_RE in integrity/trust.mjs; duplicated so the infra layer stays self-contained
const GHA_WORKFLOW_PATH_RE = /(?:^|\/)\.github\/workflows\/[^/]+\.ya?ml$/i

export function isGhaWorkflowPath(rel) {
  return GHA_WORKFLOW_PATH_RE.test(String(rel).replaceAll("\\", "/"))
}

const RULE_ID = "infra/gha-template-injection"

// untrusted inputs per actionlint expr_insecure.go + GitHub security docs; safe leaves (.sha/.number/.id/.author_association/pull_request.commits) never match because only the dangerous leaves are listed
const UNTRUSTED_RES = [
  /\bgithub\.head_ref\b/i,
  /\bgithub\.event\.issue\.(?:title|body)\b/i,
  /\bgithub\.event\.pull_request\.(?:title|body)\b/i,
  /\bgithub\.event\.pull_request\.head\.(?:ref|label)\b/i,
  /\bgithub\.event\.pull_request\.head\.repo\.default_branch\b/i,
  /\bgithub\.event\.(?:comment|review|review_comment)\.body\b/i,
  /\bgithub\.event\.discussion\.(?:title|body)\b/i,
  /\bgithub\.event\.pages(?:\.[\w*]+)*\.page_name\b/i,
  /\bgithub\.event\.commits(?:\.[\w*]+)*\.message\b/i,
  /\bgithub\.event\.head_commit\.(?:message|author\.(?:email|name))\b/i,
  /\bgithub\.event\.workflow_run\.(?:head_branch|display_title)\b/i,
  /\bgithub\.event\.label\.name\b/i,
]

// bracket-notation access normalizes to dotted form so `github.event.issue['body']` cannot evade
const normalizeExpr = (expr) =>
  expr
    .replace(/\[\s*'([\w-]+)'\s*\]/g, ".$1")
    .replace(/\[\s*"([\w-]+)"\s*\]/g, ".$1")
    .replace(/\[\s*(\d+)\s*\]/g, ".$1")

export const exprIsUntrusted = (expr) => {
  const norm = normalizeExpr(expr)
  return UNTRUSTED_RES.some((re) => re.test(norm))
}

// sink keys: run is the shell sink, script is the actions/github-script JS sink; expressions in any other key never fire
const SINK_KEY_RE = /^(\s*)(?:-\s+)?(run|script)\s*:\s*(.*)$/
const BLOCK_SCALAR_RE = /^[|>]/

// yields the content lines of one sink value: inline scalar or indentation-tracked block scalar
function collectSinkBlock(lines, keyIdx, keyIndent, inline) {
  if (inline !== "" && !BLOCK_SCALAR_RE.test(inline.trimStart())) {
    return [{ lineNo: keyIdx + 1, text: inline }]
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
  let fileWide = false
  const limit = Math.min(lines.length, 25)
  for (let i = 0; i < limit; i++) {
    const d = layeredDirectiveCoverage(lines[i] ?? "")
    if (d !== null && d.kind === "file" && d.ids.has(RULE_ID) && directiveSuppresses(d, "legacy", diffMode)) { fileWide = true; break }
  }
  const findings = []
  const seen = new Set()
  for (let i = 0; i < lines.length; i++) {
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
