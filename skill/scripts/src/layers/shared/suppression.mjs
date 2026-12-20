import { DIRECTIVE_ONLY_RULE_IDS, RULE_BY_ID } from "../../rules.mjs"
import { HARNESS_RULE_MAP } from "../../runtime/harness-rules.mjs"

// canonical directive grammar: stop-ai-slop-ignore-(next-line|line|file) <id>[,<id>...] -- <reason>
export const MAX_DIRECTIVE_RULE_IDS = 3
export const IGNORE_FILE_HEAD_LINES = 25
export const MIN_REASON_CODEPOINTS = 12
const RULE_ID_RE = /^[a-z0-9][a-z0-9_/-]*$/
const DIRECTIVE_HEAD_RE = /^\s*stop-ai-slop-ignore-(next-line|line|file)\b([\s\S]*)$/
const DIRECTIVE_ANY_RE = /stop-ai-slop-ignore-(?:next-line|line|file)\b/

export const defaultKnownRule = (id) => RULE_BY_ID.has(id) || DIRECTIVE_ONLY_RULE_IDS.has(id)

// filler vocabulary justifying nothing; a reason built only from these is a placeholder, not a justification
export const PLACEHOLDER_REASON_TOKENS = new Set([
  "temp", "temporary", "temporarily", "later", "needed", "need", "necessary", "required", "requirement",
  "intentional", "intentionally", "fine", "ok", "okay", "legacy", "ignore", "ignored", "ignoring",
  "wontfix", "hack", "hacky", "cleanup", "because", "works", "working", "correct", "correctly",
  "safe", "right", "yes", "fix", "fixed", "todo", "reason", "reasons", "whatever", "now", "here",
  "intended", "design", "normal", "valid", "expected", "known", "acceptable", "sure",
])
const REASON_STOPWORDS = new Set([
  "a", "an", "the", "this", "that", "it", "is", "of", "for", "to", "in", "on", "and", "or", "as", "at",
  "by", "we", "do", "does", "so", "be", "been", "are", "was", "were", "not", "no", "but", "with", "from",
])

const reasonTokens = (reason) =>
  reason
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => /[\p{L}]/u.test(t))

const reasonContentTokens = (reason) => reasonTokens(reason).filter((t) => !REASON_STOPWORDS.has(t))

const reasonIsWeak = (reason) => {
  const trimmed = reason.trim()
  if ([...trimmed].length < MIN_REASON_CODEPOINTS) return true
  const tokens = trimmed.split(/\s+/).filter((t) => /[\p{L}\p{N}]/u.test(t))
  if (tokens.length < 2) return true
  const content = reasonContentTokens(trimmed)
  return content.length === 0 || content.every((t) => PLACEHOLDER_REASON_TOKENS.has(t))
}

// hyphenated content tokens count separately here, unlike directive whitespace-token grading
export function justificationReasonIsWeak(reason, extraPlaceholders = new Set()) {
  const trimmed = reason.trim()
  if ([...trimmed].length < MIN_REASON_CODEPOINTS) return true
  const content = reasonContentTokens(trimmed)
  if (content.length < 2) return true
  return content.every((t) => PLACEHOLDER_REASON_TOKENS.has(t) || extraPlaceholders.has(t))
}

// a reason whose content tokens all come from the suppressed line restates the code instead of justifying the exemption
export function reasonRestatesLine(reason, targetText) {
  if (typeof reason !== "string" || typeof targetText !== "string" || targetText.trim() === "") return false
  const mine = [...new Set(reasonTokens(reason).filter((t) => t.length >= 4 && !REASON_STOPWORDS.has(t)))]
  if (mine.length < 3) return false
  const target = new Set(reasonTokens(targetText).filter((t) => t.length >= 4))
  if (target.size === 0) return false
  const overlap = mine.filter((t) => target.has(t)).length
  // strictly-greater: exactly-0.6 fired on honest detailed reasons (e.g. 3 of 5 content tokens)
  return overlap / mine.length > 0.6
}

const EXPIRES_RE = /\(expires\s+([^)\s]+)\s*\)/i
const EXPIRY_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
// null = no expiry marker; strict ISO date only, valid through the expiry day UTC (absorbs timezone skew)
export function expiryState(reason, now = new Date()) {
  const m = EXPIRES_RE.exec(reason)
  // an unclosed or garbled `(expires` marker is a malformed expiry, not the absence of one
  if (m === null) return /\(expires\b/i.test(reason) ? "malformed" : null
  const dm = EXPIRY_DATE_RE.exec(m[1].trim())
  if (dm === null) return "malformed"
  const year = Number(dm[1])
  const month = Number(dm[2])
  const day = Number(dm[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return "malformed"
  // Date.UTC maps years 0-99 onto 1900+year, so small years need explicit setUTCFullYear to mean what they say
  const date = new Date(0)
  date.setUTCFullYear(year, month - 1, day)
  date.setUTCHours(0, 0, 0, 0)
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return "malformed"
  // far-future expiry is a permanent suppression with extra steps: cap at one year out
  const cap = new Date(now.getTime())
  cap.setUTCFullYear(cap.getUTCFullYear() + 1)
  if (date.getTime() > cap.getTime()) return "malformed"
  return now.getTime() >= date.getTime() + 86_400_000 ? "expired" : "active"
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
  let expiry = null
  if (reason === null) errors.push("missing-reason")
  else if (reasonIsWeak(reason)) errors.push("weak-reason")
  else {
    expiry = expiryState(reason)
    if (expiry === "malformed") errors.push("bad-expiry-date")
    else if (expiry === "expired") errors.push("expired")
  }
  const valid = errors.length === 0
  // legacy leniency relaxes only the reason; blanket lists, unknown ids and expired directives are dead everywhere
  const legacyOk =
    expiry !== "expired" &&
    ids.size > 0 &&
    unknownIds.length === 0 &&
    tokens.length <= MAX_DIRECTIVE_RULE_IDS &&
    tokens.length > 0
  return { kind, ids, unknownIds, reason, valid, legacyOk, errors, tail, expiry }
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

// exact ids fail closed: a forward-compatible typo must not validate neighboring suppression ids
export const layeredKnownRule = (id) => RULE_BY_ID.has(id) || DIRECTIVE_ONLY_RULE_IDS.has(id) || HARNESS_RULE_MAP.has(id)

// shared per-line lookup for lexical layer checks: directive token may sit anywhere in the raw line
export function layeredDirectiveCoverage(raw) {
  const start = raw.indexOf("stop-ai-slop-ignore-")
  if (start === -1) return null
  return parseDirective(raw.slice(start), layeredKnownRule)
}

// same-line or previous-line directive suppresses; diff mode is strict, legacy leniency is full-scan only
export function lineDirectiveSuppresses(lines, idx, fileWide, diffMode, ruleId) {
  if (fileWide) return true
  const check = (raw, kinds) => {
    if (!raw) return false
    const d = layeredDirectiveCoverage(raw)
    return d !== null && kinds.includes(d.kind) && d.ids.has(ruleId) && directiveSuppresses(d, "legacy", diffMode)
  }
  if (check(lines[idx], ["line", "file"])) return true
  if (idx > 0 && check(lines[idx - 1], ["next", "file"])) return true
  return false
}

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
