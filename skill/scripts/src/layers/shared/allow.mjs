import { layeredKnownRule, validateAliasIds } from "./suppression.mjs"

/** Shared slop-allow directive parsing; callers pass their directive regex. Blank lists and junk ids are inert. */
export function parseAllowDirective(line, re, knownRule = layeredKnownRule) {
  const m = re.exec(line ?? "")
  if (m === null) return null
  const head = /stop-ai-slop-ignore-(next-line|line|file)\b/i.exec(m[0])
  const headKind = head?.[1]?.toLowerCase()
  const kind = head === null ? "alias" : headKind === "next-line" ? "next" : headKind
  // the ignore-form capture class swallows the reason tail; the rule list ends at the `--` separator
  const body = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? "").split("--")[0].trim()
  if (body === "") return null
  const v = validateAliasIds(body.split(/[\s,]+/).filter(Boolean), knownRule)
  return v.valid ? { kind, ids: v.ids } : null
}

export function parseAllowTokens(line, re, knownRule = layeredKnownRule) {
  return parseAllowDirective(line, re, knownRule)?.ids ?? null
}

const allowsRule = (parsed, ruleId) => parsed !== null && (parsed.ids.has("*") || parsed.ids.has(ruleId))

export function isAllowedLine(lines, idx, ruleId, fileAllows, re) {
  if (fileAllows.has("*") || fileAllows.has(ruleId)) return true
  const cur = parseAllowDirective(lines[idx], re)
  if ((cur?.kind === "line" || cur?.kind === "alias") && allowsRule(cur, ruleId)) return true
  if (idx > 0) {
    const prev = parseAllowDirective(lines[idx - 1], re)
    if ((prev?.kind === "next" || prev?.kind === "alias") && allowsRule(prev, ruleId)) return true
  }
  return false
}
