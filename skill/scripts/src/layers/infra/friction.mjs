import { directiveSuppresses, justificationReasonIsWeak, layeredDirectiveCoverage, lineDirectiveSuppresses } from "../shared/suppression.mjs"

const COMMENT_LINE_RE = /^\s*#\s?(.*)$/
const JUSTIFICATION_WINDOW = 3

// friction model shared by the infra config rules: the justification must sit at the key line or in a contiguous comment block directly above it
export function justificationPresent(lines, idx, constraintRe, placeholders) {
  const candidates = []
  const sameLine = lines[idx] ?? ""
  const hashAt = sameLine.indexOf("#")
  if (hashAt !== -1) candidates.push(sameLine.slice(hashAt + 1))
  for (let j = idx - 1; j >= 0 && j >= idx - JUSTIFICATION_WINDOW; j--) {
    const m = COMMENT_LINE_RE.exec(lines[j] ?? "")
    if (m === null) break
    candidates.push(m[1])
  }
  return candidates.some((c) => constraintRe.test(c) && !justificationReasonIsWeak(c, placeholders))
}

// a valid file-wide directive in the head of the file suppresses every finding of the rule below it
export function fileWideDirective(lines, ruleId, diffMode) {
  const limit = Math.min(lines.length, 25)
  for (let i = 0; i < limit; i++) {
    const d = layeredDirectiveCoverage(lines[i] ?? "")
    if (d !== null && d.kind === "file" && d.ids.has(ruleId) && directiveSuppresses(d, "legacy", diffMode)) return true
  }
  return false
}

// shared per-line scan skeleton of the infra config rules: hit test first, then diff scoping, directives, friction
export function collectLineFindings({ rel, lines, ruleId, onlyLines = null, hitAt, reasonAt, friction = null }) {
  const diffMode = onlyLines !== null
  const fileWide = fileWideDirective(lines, ruleId, diffMode)
  const findings = []
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? ""
    const hit = hitAt(raw, i)
    if (hit === null) continue
    const lineNo = i + 1
    if (onlyLines !== null && !onlyLines.has(lineNo)) continue
    if (lineDirectiveSuppresses(lines, i, fileWide, diffMode, ruleId)) continue
    if (friction !== null && friction(lines, i)) continue
    findings.push({
      rel,
      rule: ruleId,
      severity: "warning",
      lineNo,
      lines: [raw],
      reason: reasonAt(hit),
    })
  }
  return findings
}
