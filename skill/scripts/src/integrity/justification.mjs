import { stripCommentMarker } from "../profiles.mjs"
import { justificationReasonIsWeak } from "../layers/shared/suppression.mjs"

export function extractInlineComment(line, profile) {
  if (!profile) return ""
  let quote = null
  let esc = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quote !== null) {
      if (esc) esc = false
      else if (ch === "\\") esc = true
      else if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch
      continue
    }
    if (ch === "/" && line[i + 1] === "/" && profile.prefixes?.includes("//")) {
      return line.slice(i)
    }
    if (ch === "/" && line[i + 1] === "*") return line.slice(i)
    if (ch === "#" && profile.prefixes?.includes("#")) return line.slice(i)
  }
  return ""
}

export const GO_LOG_JUSTIFICATION_PLACEHOLDERS = new Set(["best", "effort", "deliberate", "deliberately"])

function goLogJustificationComment(text) {
  const stripped = stripCommentMarker(text.trim()).trim()
  return stripped !== "" && !/^(?:todo|fixme)\b/i.test(stripped) && !justificationReasonIsWeak(stripped, GO_LOG_JUSTIFICATION_PLACEHOLDERS)
}

export function goLogBlockDocumented(lines, kinds, openIdx, closeIdx, profile) {
  for (let k = openIdx - 1; k >= 0 && (kinds[k] === "comment" || kinds[k] === "doc"); k--) {
    if (goLogJustificationComment(lines[k] ?? "")) return true
  }
  for (let k = openIdx; k <= closeIdx; k++) {
    if ((kinds[k] === "comment" || kinds[k] === "doc") && goLogJustificationComment(lines[k] ?? "")) return true
    const inline = extractInlineComment(lines[k] ?? "", profile)
    if (inline !== "" && goLogJustificationComment(inline)) return true
  }
  return false
}
