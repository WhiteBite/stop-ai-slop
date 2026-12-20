import { stripCommentMarker } from "../profiles.mjs"
import { justificationReasonIsWeak } from "../layers/shared/suppression.mjs"

export function extractInlineCommentsAt(line, profile) {
  if (!profile) return []
  const comments = []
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
      comments.push({ text: line.slice(i), index: i })
      break
    }
    if (ch === "/" && line[i + 1] === "*") {
      const close = line.indexOf("*/", i + 2)
      comments.push({ text: close === -1 ? line.slice(i) : line.slice(i, close + 2), index: i })
      if (close === -1) break
      i = close + 1
      continue
    }
    if (ch === "#" && profile.prefixes?.includes("#")) {
      comments.push({ text: line.slice(i), index: i })
      break
    }
  }
  return comments
}

export function extractInlineCommentAt(line, profile) {
  const first = extractInlineCommentsAt(line, profile)[0]
  return first === undefined ? null : { text: line.slice(first.index), index: first.index }
}

export function extractInlineComment(line, profile) {
  return extractInlineCommentAt(line, profile)?.text ?? ""
}

export const GO_LOG_JUSTIFICATION_PLACEHOLDERS = new Set(["best", "effort", "deliberate", "deliberately"])

function goLogJustificationComment(text) {
  const stripped = stripCommentMarker(text.trim()).trim()
  return stripped !== "" && !/^(?:todo|fixme)\b/i.test(stripped) && !justificationReasonIsWeak(stripped, GO_LOG_JUSTIFICATION_PLACEHOLDERS)
}

// same-line handler groups assign preceding comments to the earliest opener and trailing comments to the latest closer
export function goLogBlockDocumented(lines, kinds, openIdx, closeIdx, profile, span = null) {
  const positional = span !== null && Number.isInteger(span.startCol) && Number.isInteger(span.endCol)
  const ownsPreceding = !positional || (span.startCountOnLine ?? 1) === 1 || span.startRankOnLine === 0
  if (ownsPreceding) {
    for (let k = openIdx - 1; k >= 0 && (kinds[k] === "comment" || kinds[k] === "doc"); k--) {
      if (goLogJustificationComment(lines[k] ?? "")) return true
    }
  }
  const insideSpan = (lineNo, col) => {
    if (lineNo < openIdx || lineNo > closeIdx) return false
    if (lineNo === openIdx && col < span.startCol) return false
    if (lineNo === closeIdx && col > span.endCol) return false
    return true
  }
  const ownsTrailing = !positional || (span.endCountOnLine ?? 1) === 1 || span.endRankOnLine === (span.endCountOnLine ?? 1) - 1
  for (let k = openIdx; k <= closeIdx; k++) {
    if ((kinds[k] === "comment" || kinds[k] === "doc") && goLogJustificationComment(lines[k] ?? "")) return true
    for (const inline of extractInlineCommentsAt(lines[k] ?? "", profile)) {
      if (!goLogJustificationComment(inline.text)) continue
      if (!positional) return true
      const preceding = k === openIdx && inline.index < span.startCol
      const trailing = k === closeIdx && inline.index > span.endCol
      if (insideSpan(k, inline.index) || (preceding && ownsPreceding) || (trailing && ownsTrailing)) return true
    }
  }
  return false
}
