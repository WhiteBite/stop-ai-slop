import { layeredKnownRule, validateAliasIds } from "./suppression.mjs"

/** Shared slop-allow directive parsing; callers pass their directive regex. Blank lists and junk ids are inert. */
export function parseAllowTokens(line, re, knownRule = layeredKnownRule) {
  const m = re.exec(line ?? "")
  if (m === null) return null
  // the ignore-form capture class swallows the reason tail; the rule list ends at the `--` separator
  const body = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? "").split("--")[0].trim()
  if (body === "") return null
  const v = validateAliasIds(body.split(/[\s,]+/).filter(Boolean), knownRule)
  return v.valid ? v.ids : null
}

export function isAllowedLine(lines, idx, ruleId, fileAllows, re) {
  if (fileAllows.has("*") || fileAllows.has(ruleId)) return true
  const cur = parseAllowTokens(lines[idx], re)
  if (cur !== null && (cur.has("*") || cur.has(ruleId))) return true
  if (idx > 0) {
    const prev = parseAllowTokens(lines[idx - 1], re)
    if (prev !== null && (prev.has("*") || prev.has(ruleId))) return true
  }
  return false
}
