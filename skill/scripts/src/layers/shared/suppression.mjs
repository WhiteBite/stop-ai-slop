import { DIRECTIVE_ONLY_RULE_IDS, RULE_BY_ID } from "../../rules.mjs"

// canonical directive grammar: stop-ai-slop-ignore-(next-line|line|file) <id>[,<id>...] -- <reason>
export const MAX_DIRECTIVE_RULE_IDS = 3
export const IGNORE_FILE_HEAD_LINES = 25
export const MIN_REASON_CODEPOINTS = 12
const RULE_ID_RE = /^[a-z0-9][a-z0-9_/-]*$/
const DIRECTIVE_HEAD_RE = /^\s*stop-ai-slop-ignore-(next-line|line|file)\b([\s\S]*)$/
const DIRECTIVE_ANY_RE = /stop-ai-slop-ignore-(?:next-line|line|file)\b/

export const defaultKnownRule = (id) => RULE_BY_ID.has(id) || DIRECTIVE_ONLY_RULE_IDS.has(id)

const reasonIsWeak = (reason) => {
  const trimmed = reason.trim()
  if ([...trimmed].length < MIN_REASON_CODEPOINTS) return true
  const tokens = trimmed.split(/\s+/).filter((t) => /[\p{L}\p{N}]/u.test(t))
  return tokens.length < 2
}

// null = not a directive; valid = full canonical grammar; legacyOk = suppresses in legacy full-scan (reason relaxed)
export function parseDirective(body, knownRule = defaultKnownRule) {
  const m = DIRECTIVE_HEAD_RE.exec(body ?? "")
  if (m === null) return null
  const kind = m[1] === "next-line" ? "next" : m[1]
  // inline block-comment closers are syntax debris, not rule tokens
  const tail = m[2].replace(/(?:\*\/|-->|--\}\})\s*$/, "")
  const sepIdx = tail.indexOf("--")
  const listPart = (sepIdx === -1 ? tail : tail.slice(0, sepIdx)).trim()
  const reason = sepIdx === -1 ? null : tail.slice(sepIdx + 2).replace(/\*\/\s*$/, "").replace(/-->\s*$/, "").trim()
  const tokens = listPart.split(/[\s,]+/).filter((w) => w !== "")
  const errors = []
  const ids = new Set()
  const unknownIds = []
  if (tokens.length === 0) errors.push("missing-rule-list")
  if (tokens.length > MAX_DIRECTIVE_RULE_IDS) errors.push("too-many-ids")
  for (const t of tokens) {
    if (!RULE_ID_RE.test(t) || !knownRule(t)) unknownIds.push(t)
    else ids.add(t)
  }
  if (unknownIds.length > 0) errors.push("unknown-id")
  if (reason === null) errors.push("missing-reason")
  else if (reasonIsWeak(reason)) errors.push("weak-reason")
  const valid = errors.length === 0
  // legacy full-scan leniency relaxes only the reason; blanket lists and unknown ids are dead everywhere
  const legacyOk =
    ids.size > 0 &&
    unknownIds.length === 0 &&
    tokens.length <= MAX_DIRECTIVE_RULE_IDS &&
    tokens.length > 0
  return { kind, ids, unknownIds, reason, valid, legacyOk, errors, tail }
}

export const isDirectiveText = (text) => DIRECTIVE_ANY_RE.test(text ?? "")

// positioning constraints: ignore-file only in the head, at most one per file
export function validateDirectivePositions(directives) {
  let fileSeen = false
  for (const d of directives) {
    if (d.kind !== "file") continue
    if (d.lineNo > IGNORE_FILE_HEAD_LINES) {
      d.valid = false
      d.legacyOk = false
      if (!d.errors.includes("file-directive-position")) d.errors.push("file-directive-position")
    } else if (fileSeen) {
      d.valid = false
      d.legacyOk = false
      if (!d.errors.includes("duplicate-file-directive")) d.errors.push("duplicate-file-directive")
    } else fileSeen = true
  }
  return directives
}

// strict: only valid directives suppress; legacy: valid + legacyOk suppress (full-scan only)
export function directiveSuppresses(d, model, diffMode) {
  if (diffMode || model === "strict") return d.valid
  return d.valid || d.legacyOk
}

// layer catalogs are prefix-namespaced; comment-catalog ids match exactly, junk tokens fail both tests
export const layeredKnownRule = (id) =>
  RULE_BY_ID.has(id) || DIRECTIVE_ONLY_RULE_IDS.has(id) || /^(?:ui|prose|meta|context|integrity|arch|epistemic|drift|clone|harness)\//.test(id)

// alias directives (slop-allow / reflex-override) share the id validation so they cannot bypass with junk ids
export function validateAliasIds(tokens, knownRule) {
  const ids = new Set()
  const unknownIds = []
  for (const t of tokens) {
    if (t === "*") {
      ids.add(t)
      continue
    }
    if (!RULE_ID_RE.test(t) || !knownRule(t)) unknownIds.push(t)
    else ids.add(t)
  }
  return { ids, unknownIds, valid: unknownIds.length === 0 && ids.size > 0 && ids.size <= MAX_DIRECTIVE_RULE_IDS }
}
