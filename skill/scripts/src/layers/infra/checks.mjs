import { isExcludedPath, toRel } from "../../runtime/paths.mjs"
import { readScannable } from "../../runtime/diskio.mjs"
import { isGeneratedFile } from "../../generated.mjs"
import { directiveSuppresses, justificationReasonIsWeak, layeredKnownRule, parseDirective } from "../shared/suppression.mjs"

// Official spec filenames plus the conventional override/env variants; custom `-f` names are unknowable.
const COMPOSE_FILE_RE = /^(?:docker-compose|compose)(?:[._-][^/.]+)*\.ya?ml$/i

export function isComposeFilePath(rel) {
  const base = String(rel).replaceAll("\\", "/").split("/").pop()
  return COMPOSE_FILE_RE.test(base)
}

// uniform root indentation is legal YAML: indented version is root only if a canonical root key shares its indent
const VERSION_KEY_RE = /^([ \t]*)["']?version["']?\s*:(?=\s|$)/
const ROOT_KEY_RE = /^([ \t]*)(?:services|name|networks|volumes|configs|secrets)\s*:(?=\s|$)/
const COMMENT_LINE_RE = /^\s*#\s?(.*)$/

const RULE_ID = "infra/compose-obsolete-version"

const directiveCoverage = (raw) => {
  const start = raw.indexOf("stop-ai-slop-ignore-")
  if (start === -1) return null
  return parseDirective(raw.slice(start), layeredKnownRule)
}

// diff mode is strict: only canonical directives (reason after `--`) suppress, legacy leniency is full-scan only
function suppressed(lines, idx, fileWide, diffMode) {
  if (fileWide) return true
  const check = (raw, kinds) => {
    if (!raw) return false
    const d = directiveCoverage(raw)
    return d !== null && kinds.includes(d.kind) && d.ids.has(RULE_ID) && directiveSuppresses(d, "legacy", diffMode)
  }
  if (check(lines[idx], ["line", "file"])) return true
  if (idx > 0 && check(lines[idx - 1], ["next", "file"])) return true
  return false
}

// friction model: comment must name the constraint class; bare «stack» is adjacency luck («production stack»), and constraint tokens never count toward the content minimum
const CONSTRAINT_RE = /\bswarm\b|\bstack\s+deploy\w*|\bdocker\s+stack\b|\bv1\b|\bcompatib\w*/i
const CONSTRAINT_PLACEHOLDERS = new Set(["swarm", "stack", "v1", "compatibility", "compatible", "version", "compose", "docker"])
const JUSTIFICATION_WINDOW = 3
const justificationPresent = (lines, idx) => {
  const candidates = []
  const sameLine = lines[idx] ?? ""
  const hashAt = sameLine.indexOf("#")
  if (hashAt !== -1) candidates.push(sameLine.slice(hashAt + 1))
  for (let j = idx - 1; j >= 0 && j >= idx - JUSTIFICATION_WINDOW; j--) {
    const m = COMMENT_LINE_RE.exec(lines[j] ?? "")
    if (m === null) break
    candidates.push(m[1])
  }
  return candidates.some((c) => CONSTRAINT_RE.test(c) && !justificationReasonIsWeak(c, CONSTRAINT_PLACEHOLDERS))
}

export function checkComposeObsoleteVersion(rel, text, opts = {}) {
  const normRel = String(rel).replaceAll("\\", "/")
  // U+FEFF survives input decoding (ignoreBOM decoding keeps it as a character); strip a leading one
  const lines = text.replaceAll("\r\n", "\n").replace(/^\uFEFF/, "").split("\n")
  const onlyLines = opts.onlyLines instanceof Set ? opts.onlyLines : null
  const diffMode = onlyLines !== null
  const rootIndents = new Set()
  for (const raw of lines) {
    const m = ROOT_KEY_RE.exec(raw ?? "")
    if (m !== null) rootIndents.add(m[1])
  }
  let fileWide = false
  const limit = Math.min(lines.length, 25)
  for (let i = 0; i < limit; i++) {
    const d = directiveCoverage(lines[i] ?? "")
    if (d !== null && d.kind === "file" && d.ids.has(RULE_ID) && directiveSuppresses(d, "legacy", diffMode)) { fileWide = true; break }
  }
  const findings = []
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? ""
    const vm = VERSION_KEY_RE.exec(raw)
    if (vm === null) continue
    if (vm[1] !== "" && !rootIndents.has(vm[1])) continue
    const lineNo = i + 1
    if (onlyLines !== null && !onlyLines.has(lineNo)) continue
    if (suppressed(lines, i, fileWide, diffMode)) continue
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
