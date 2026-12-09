import { isDirectiveText } from "../layers/shared/suppression.mjs"
export const TS_EXT_RE = /\.(?:[cm]?ts|tsx)$/i
export const PY_EXT_RE = /\.py$/i
export const SAFETY_RE = /(?:\/\/|#)\s*SAFETY\s*:\s*\S/i

export const TS_DOUBLE_CAST_RE = /\bas\s+(?:unknown|any)\s+as\s+[A-Za-z_$][A-Za-z0-9_$<>,.\s|&[\]]*/
export const TS_AS_ANY_RE = /\bas\s+any\b/
export const PY_CAST_ANY_RE = /\bcast\s*\(\s*Any\s*,/
export const PY_DEF_RE = /^\s*(?:async\s+)?def\s+\w+\s*\(([^)]*)\)/

function stripStringsForTypes(line) {
  return line
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/'(?:\\.|[^'\\])*'/g, "''")
    .replace(/`(?:\\.|[^`\\])*`/g, "``")
}

function hasSafetyComment(lines, idx) {
  if (SAFETY_RE.test(lines[idx] ?? "")) return true
  if (idx > 0 && SAFETY_RE.test(lines[idx - 1] ?? "")) return true
  return false
}

export function checkTypeDisciplineLines(rel, lines, opts = {}) {
  const isTs = TS_EXT_RE.test(rel)
  const isPy = PY_EXT_RE.test(rel)
  if (!isTs && !isPy) return []
  const targetLines = opts.targetLines instanceof Set ? opts.targetLines : null
  const findings = []

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1
    if (targetLines !== null && !targetLines.has(lineNo)) continue
    const raw = lines[i] ?? ""
    const trimmed = raw.trim()
    if (trimmed === "" || trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*") || trimmed.startsWith("#")) continue
    if (isDirectiveText(raw)) continue
    if (hasSafetyComment(lines, i)) continue

    const code = stripStringsForTypes(raw).replace(/\/\/.*$/, "").replace(/#.*$/, "")

    if (isTs) {
      if (TS_DOUBLE_CAST_RE.test(code)) {
        const m = TS_DOUBLE_CAST_RE.exec(code)
        findings.push({
          rel,
          rule: "integrity/type-escape-chain",
          severity: "error",
          lineNo,
          lines: [raw.trim()],
          reason: `double type-escape cast "${m[0].trim().slice(0, 50)}" without // SAFETY:`,
        })
      } else if (TS_AS_ANY_RE.test(code)) {
        findings.push({
          rel,
          rule: "integrity/type-escape-chain",
          severity: "warning",
          lineNo,
          lines: [raw.trim()],
          reason: "unannotated `as any` escape without // SAFETY:",
        })
      }
    } else if (isPy) {
      if (PY_CAST_ANY_RE.test(code)) {
        findings.push({
          rel,
          rule: "integrity/type-escape-chain",
          severity: "warning",
          lineNo,
          lines: [raw.trim()],
          reason: "unannotated `cast(Any, ...)` escape without # SAFETY:",
        })
      } else {
        const defM = PY_DEF_RE.exec(code)
        if (defM !== null) {
          const anyParams = (defM[1].match(/:\s*Any\b/g) ?? []).length
          if (anyParams >= 2) {
            findings.push({
              rel,
              rule: "integrity/type-escape-chain",
              severity: "warning",
              lineNo,
              lines: [raw.trim()],
              reason: `${anyParams} unmotivated ': Any' parameters without # SAFETY:`,
            })
          }
        }
      }
    }
  }
  return findings
}
