/** Shared slop-allow directive parsing; callers pass their directive regex. */
export function parseAllowTokens(line, re) {
  const m = re.exec(line ?? "")
  if (m === null) return null
  const body = (m[1] ?? m[2] ?? "").trim()
  if (body === "") return new Set(["*"])
  return new Set(body.split(/[\s,]+/).filter(Boolean))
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
