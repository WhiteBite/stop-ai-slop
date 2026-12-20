import { isExcludedPath, toRel } from "../../runtime/paths.mjs"
import { readScannable } from "../../runtime/diskio.mjs"
import { isGeneratedFile } from "../../generated.mjs"
import { justificationReasonIsWeak, layeredKnownRule, parseDirective } from "../shared/suppression.mjs"

// Official spec filenames plus the conventional override/env variants; custom `-f` names are unknowable.
const COMPOSE_FILE_RE = /^(?:docker-compose|compose)(?:[._-][^/.]+)*\.ya?ml$/i

export function isComposeFilePath(rel) {
  const base = String(rel).replaceAll("\\", "/").split("/").pop()
  return COMPOSE_FILE_RE.test(base)
}

// top-level keys sit at column zero in YAML; an indented `version:` is nested data, not the compose key
const VERSION_KEY_RE = /^["']?version["']?\s*:(?=\s|$)/
const COMMENT_LINE_RE = /^\s*#\s?(.*)$/

const RULE_ID = "infra/compose-obsolete-version"

const directiveCoverage = (raw) => {
  const start = raw.indexOf("stop-ai-slop-ignore-")
  if (start === -1) return null
  const d = parseDirective(raw.slice(start), layeredKnownRule)
  if (d === null || !(d.valid || d.legacyOk)) return null
  return d
}

function suppressed(lines, idx, fileWide) {
  if (fileWide) return true
  const check = (raw, kinds) => {
    if (!raw) return false
    const d = directiveCoverage(raw)
    return d !== null && kinds.includes(d.kind) && d.ids.has(RULE_ID)
  }
  if (check(lines[idx], ["line", "file"])) return true
  if (idx > 0 && check(lines[idx - 1], ["next", "file"])) return true
  return false
}

// friction model: an adjacent comment must carry a concrete topical reason; bare «legacy»/«needed» noise
// and unrelated file headers do not exempt — without topicality any header comment above the key would
const TOPICAL_REASON_RE = /\b(?:version|compose|swarm)\b/i
const justificationPresent = (lines, idx) => {
  const candidates = []
  const sameLine = lines[idx] ?? ""
  const hashAt = sameLine.indexOf("#")
  if (hashAt !== -1) candidates.push(sameLine.slice(hashAt + 1))
  for (let j = idx - 1; j >= 0; j--) {
    const m = COMMENT_LINE_RE.exec(lines[j] ?? "")
    if (m === null) break
    candidates.push(m[1])
  }
  return candidates.some((c) => TOPICAL_REASON_RE.test(c) && !justificationReasonIsWeak(c))
}

export function checkComposeObsoleteVersion(rel, text, opts = {}) {
  const normRel = String(rel).replaceAll("\\", "/")
  const lines = text.replaceAll("\r\n", "\n").split("\n")
  const onlyLines = opts.onlyLines instanceof Set ? opts.onlyLines : null
  let fileWide = false
  const limit = Math.min(lines.length, 25)
  for (let i = 0; i < limit; i++) {
    const d = directiveCoverage(lines[i] ?? "")
    if (d !== null && d.kind === "file" && d.ids.has(RULE_ID)) { fileWide = true; break }
  }
  const findings = []
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? ""
    if (!VERSION_KEY_RE.test(raw)) continue
    const lineNo = i + 1
    if (onlyLines !== null && !onlyLines.has(lineNo)) continue
    if (suppressed(lines, i, fileWide)) continue
    if (justificationPresent(lines, i)) continue
    findings.push({
      rel: normRel,
      rule: RULE_ID,
      severity: "warning",
      lineNo,
      lines: [raw],
      reason: "obsolete top-level version key (Compose v2 ignores it with a warning)",
    })
  }
  return findings
}

export function checkInfraFiles(files, root, { excludePaths = [], genCtx = null, scanContext = null } = {}) {
  const findings = []
  for (const file of files) {
    const rel = scanContext ? scanContext.scanRel(file) : toRel(root, file)
    if (!isComposeFilePath(rel)) continue
    if (isExcludedPath(rel, excludePaths)) continue
    const text = scanContext ? scanContext.text(file) : readScannable(file)
    if (typeof text !== "string") continue
    const generated = scanContext ? scanContext.generated(file, "scan") : isGeneratedFile(rel, text, genCtx)
    if (generated) continue
    findings.push(...checkComposeObsoleteVersion(rel, text))
  }
  return findings
}
