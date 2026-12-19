import { createHash } from "node:crypto"
import { RULES, RULE_BY_ID, RULES_VERSION } from "../rules.mjs"
import { HARNESS_RULES, findHarnessRule, harnessRuleField } from "./harness-rules.mjs"
import { fingerprint } from "../baseline.mjs"
import { createPaint, supportsColor } from "./picture.mjs"
import { T, rt } from "./i18n.mjs"
import { scanWarnings } from "./diskio.mjs"
import { packageVersion } from "./version.mjs"

import {
  stripControlChars,
  sanitizeQuotedSnippet,
  sanitizeRepoPath,
  sanitizeUntrustedFragment,
  quoteUntrusted,
  UNTRUSTED_NOTE,
} from "./diskio.mjs"

export {
  stripControlChars,
  sanitizeQuotedSnippet,
  neutralizeCapOutput,
  neutralizeUntrustedText,
  sanitizeUntrustedFragment,
  sanitizeRepoPath,
  redactInjection,
  sanitizeUntrustedInner,
  quoteUntrusted,
  sanitizeLinesUntrusted,
  UNTRUSTED_BEGIN,
  UNTRUSTED_END,
  UNTRUSTED_NOTE,
  REDACTED_TOKEN,
} from "./diskio.mjs"

export function sortedFindings(findings) {
  return [...findings].sort((a, b) => (a.rel === b.rel ? a.lineNo - b.lineNo : a.rel < b.rel ? -1 : 1))
}

export function normalizeFindingContent(lines) {
  if (!Array.isArray(lines)) return ""
  return lines.map((line) => String(line ?? "").replace(/\s+/g, " ").trim()).join("\n")
}

export function findingContentHash(f) {
  let content = normalizeFindingContent(f.lines)
  if (content === "") content = String(f.reason ?? "").replace(/\s+/g, " ").trim()
  if (content === "") content = String(f.picture ?? "").replace(/\s+/g, " ").trim()
  if (content === "" && Array.isArray(f.related)) {
    content = f.related.map((rel) => `${rel.rel}:${String(rel.message ?? "").replace(/\s+/g, " ").trim()}`).join("\n")
  }
  return createHash("sha256").update(content).digest("hex").slice(0, 16)
}

export function findingDedupKey(f) {
  return `${f.rel}\0${f.rule}\0${findingContentHash(f)}`
}

function occurrenceLines(f) {
  if (Array.isArray(f.occurrences)) return f.occurrences.filter((line) => Number.isInteger(line) && line >= 1)
  return Number.isInteger(f.lineNo) && f.lineNo >= 1 ? [f.lineNo] : []
}

// Line position is deliberately outside the key: moving identical content must not respawn it.
export function dedupeFindings(findings) {
  const byKey = new Map()
  const out = []
  for (const f of findings) {
    const key = findingDedupKey(f)
    const existing = byKey.get(key)
    if (existing === undefined) {
      const copy = { ...f }
      const lines = [...new Set(occurrenceLines(copy))].sort((a, b) => a - b)
      if (lines.length > 1) {
        copy.occurrenceCount = lines.length
        copy.occurrences = lines
      } else {
        delete copy.occurrenceCount
        delete copy.occurrences
      }
      byKey.set(key, copy)
      out.push(copy)
      continue
    }
    const lines = [...new Set([...occurrenceLines(existing), ...occurrenceLines(f)])].sort((a, b) => a - b)
    if (lines.length > 1) {
      existing.occurrenceCount = lines.length
      existing.occurrences = lines
    }
  }
  return out
}

// one file repeating a rule is one problem: keep the first PER_FILE_RULE_CAP, collapse the rest into a summary
export const PER_FILE_RULE_CAP = 5
export function capFindingsVolume(findings, cap = PER_FILE_RULE_CAP) {
  findings = dedupeFindings(findings)
  const counts = new Map()
  for (const f of findings) {
    const key = f.rel + String.fromCharCode(10) + f.rule
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  if (![...counts.values()].some((n) => n > cap)) return findings
  const emitted = new Map()
  const summarized = new Set()
  const out = []
  for (const f of findings) {
    const key = f.rel + String.fromCharCode(10) + f.rule
    const total = counts.get(key)
    const seen = emitted.get(key) ?? 0
    if (total <= cap || seen < cap) {
      out.push(f)
      emitted.set(key, seen + 1)
      continue
    }
    if (!summarized.has(key)) {
      summarized.add(key)
      out.push({
        rel: f.rel,
        rule: f.rule,
        severity: f.severity,
        lineNo: f.lineNo,
        lines: [],
        reason: `and ${total - cap} more ${f.rule} finding(s) in this file`,
        volumeSummary: true,
      })
    }
  }
  return out
}

const withReason = (msg, f) => {
  if (f.reason === undefined) return msg
  const reason = sanitizeUntrustedFragment(f.reason, 80)
  return msg === "" ? reason : `${msg} (${reason})`
}

const withOccurrences = (msg, f, key = "findingOccurrencesSuffix") =>
  f.occurrenceCount > 1 ? `${msg}${T(key, f.occurrenceCount)}` : msg

// fixHint is repo-controlled and needs redaction; static rule fallback text is trusted but still length-capped.
function safeFixText(f, maxLen = 160) {
  const fix = f.fixHint ?? ruleField(f.rule, "instead")
  if (typeof fix !== "string" || fix === "") return ""
  if (typeof f.fixHint !== "string" || f.fixHint === "") return sanitizeQuotedSnippet(fix, maxLen)
  return sanitizeUntrustedFragment(fix, maxLen)
}

function ruleField(ruleId, key) {
  if (RULE_BY_ID.has(ruleId)) return rt(ruleId, key)
  const hr = findHarnessRule(ruleId)
  if (hr !== null) return harnessRuleField(hr, key)
  return ""
}

function ruleMessageRaw(ruleId) {
  if (RULE_BY_ID.has(ruleId)) return RULE_BY_ID.get(ruleId).message
  const hr = findHarnessRule(ruleId)
  return hr !== null ? hr.message : ruleId
}

function agentRuleTemplate(ruleId) {
  return { what: ruleField(ruleId, "message"), why: ruleField(ruleId, "why"), howToFix: ruleField(ruleId, "instead") }
}

// Machine-shaped reasons are detector classifications; freeform reasons stay quoted as untrusted fragments.
function agentPatternFragment(f) {
  if (typeof f.reason !== "string" || f.reason.trim() === "") return ""
  const raw = f.reason.trim()
  if (/^[A-Za-z0-9][A-Za-z0-9_:+./-]{0,79}$/.test(raw)) return sanitizeQuotedSnippet(raw, 80)
  return quoteUntrusted(raw, 60)
}

function agentEvidence(f) {
  const pattern = agentPatternFragment(f)
  return pattern === "" ? null : { label: "agentPatternLabel", text: pattern }
}

function transformInfo(ruleId, finding) {
  const hr = findHarnessRule(ruleId)
  if (hr === null) return null
  const ruleTier = harnessRuleField(hr, "tier")
  const recipes = harnessRuleField(hr, "transform")
  if (!Array.isArray(recipes) || recipes.length === 0) return typeof ruleTier === "string" ? { tier: ruleTier } : null
  const reason = String(finding.reason ?? "")
  const tag = reason.split(":", 1)[0].trim()
  const lower = reason.toLowerCase()
  const matched = recipes.find((recipe) =>
    (recipe.tags ?? []).some((candidate) =>
      candidate === tag || (candidate.endsWith(":") && tag.startsWith(candidate)) || (candidate.length >= 8 && lower.includes(candidate.toLowerCase())),
    ),
  )
  const recipe = matched ?? (recipes.length === 1 ? recipes[0] : null)
  const tier = recipe?.tier ?? ruleTier
  if (typeof tier !== "string" && recipe === null) return null
  return { ...(recipe ?? {}), tier }
}

export function artifactUri(rel) {
  return sanitizeRepoPath(rel)
    .replaceAll("\\", "/")
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/")
}

function resultFingerprint(f) {
  if (Array.isArray(f.lines) && f.lines.length > 0) return fingerprint(f)
  return createHash("sha256")
    .update(`${f.rel}\0${f.rule}\0${f.lineNo}\0${f.reason ?? ""}`)
    .digest("hex")
    .slice(0, 16)
}

export function toolVersion() {
  try {
    return packageVersion()
  } catch {
    return "0.0.0"
  }
}

// semver build metadata: cache keys and bench attribution need the rules stamp without reparsing prose
export function toolVersionLine() {
  return `${toolVersion()}+rules.${RULES_VERSION}`
}

function ruleConfiguredActive(id, experimental, config) {
  const explicit = config?.rules?.get(id) ?? config?.harnessRules?.get(id)
  const positiveOverride = (config?.overrides ?? []).some((o) => {
    const severity = o.rules.get(id)
    return severity !== undefined && severity !== "off"
  })
  if (explicit !== undefined) return explicit !== "off" || positiveOverride
  if (experimental && config?.experimentalRules === false) return positiveOverride
  return true
}

const DIFF_SYNTHESIZED_RULES = new Set(["vend/suppression-added", "vend/suppression-used"])

function emptyMergedTestCoverage() {
  return {
    files: 0,
    extractedBlocks: 0,
    unextractedFiles: 0,
    failedBlocks: 0,
    unextractedBlocks: 0,
    pendingBlocks: 0,
    unresolvedBlocks: 0,
    unresolvedBlockFiles: [],
    failedBlockFiles: [],
    desyncedFiles: [],
  }
}

export function createScanCoverage(config = null, { harnessLayers = ["test"], includeDiffOnly = false } = {}) {
  const scanRules = [
    ...RULES.filter((r) => {
      if (includeDiffOnly) return true
      if (DIFF_SYNTHESIZED_RULES.has(r.id)) return false
      return r.id !== "vend/self-suppression" || config?.suppressionModel === "strict"
    }),
    ...HARNESS_RULES.filter((r) => harnessLayers.includes(r.layer) && (includeDiffOnly || r.diffOnly !== true)),
  ]
  let active = 0, experimentalActive = 0, experimentalTotal = 0
  for (const rule of scanRules) {
    const experimental = rule.experimental === true
    if (experimental) experimentalTotal++
    const enabled = ruleConfiguredActive(rule.id, experimental, config)
    if (enabled) active++
    if (experimental && enabled) experimentalActive++
  }
  return {
    rules: { active, total: scanRules.length, experimentalActive, experimentalTotal, experimentalInactive: experimentalTotal - experimentalActive },
    files: {
      scanned: 0,
      skipped: 0,
      skippedByReason: { excluded: 0, generatedExempt: 0, binary: 0, oversize: 0, renderNeeded: 0, scanLimit: 0, nonCode: 0, deleted: 0 },
    },
    test: emptyMergedTestCoverage(),
  }
}

export function noteFileScanned(coverage, count = 1) {
  if (coverage !== null && coverage !== undefined) coverage.files.scanned += count
}

export function noteFileSkipped(coverage, reason, count = 1) {
  if (coverage === null || coverage === undefined || count === 0) return
  coverage.files.skipped += count
  coverage.files.skippedByReason[reason] = (coverage.files.skippedByReason[reason] ?? 0) + count
}

export function mergeTestCoverage(coverage, testCoverage) {
  if (coverage === null || coverage === undefined || testCoverage === null || testCoverage === undefined) return
  if (coverage.test === null && testCoverage.testFiles === 0) return
  if (coverage.test === null) coverage.test = emptyMergedTestCoverage()
  coverage.test.files += testCoverage.testFiles
  coverage.test.extractedBlocks += testCoverage.extractedBlocks
  coverage.test.unextractedFiles += testCoverage.unextractedFiles.length
  coverage.test.failedBlocks += testCoverage.failedBlocks
  coverage.test.unextractedBlocks += testCoverage.unextractedBlocks ?? 0
  coverage.test.pendingBlocks += testCoverage.pendingBlocks ?? 0
  coverage.test.unresolvedBlocks += testCoverage.unresolvedBlocks ?? 0
  // File paths inside machine coverage objects are repo-controlled; sanitize at the merge boundary so rdjson/SARIF never carry raw names.
  const sanitizeEntry = (f) => ({ ...f, rel: sanitizeRepoPath(f.rel) })
  coverage.test.unresolvedBlockFiles.push(...(testCoverage.unresolvedBlockFiles ?? []).map(sanitizeEntry))
  coverage.test.failedBlockFiles.push(...(testCoverage.failedBlockFiles ?? []).map(sanitizeEntry))
  coverage.test.desyncedFiles.push(...(testCoverage.desyncedFiles ?? []).map(sanitizeEntry))
}

const coverageReasonName = (key) => key.replace(/[A-Z]/g, (ch) => "-" + ch.toLowerCase())
const desyncedFileCount = (test) => Array.isArray(test?.desyncedFiles) ? test.desyncedFiles.length : (test?.desyncedFiles ?? 0)

export function coverageLine(coverage) {
  const r = coverage.rules
  const f = coverage.files
  const reasons = Object.entries(f.skippedByReason)
    .filter(([, count]) => count > 0)
    .map(([key, count]) => `${coverageReasonName(key)}=${count}`)
  if (r.experimentalInactive > 0) reasons.push(`experimental-off=${r.experimentalInactive}`)
  let line = `coverage: rules=${r.active}/${r.total} files=${f.scanned} skipped=${f.skipped}`
  if (reasons.length > 0) line += ` (reasons: ${reasons.join(", ")})`
  line += ` test-blocks=${coverage.test.extractedBlocks} unextracted-test-files=${coverage.test.unextractedFiles}`
  line += ` test-files=${coverage.test.files} experimental=${r.experimentalActive}/${r.experimentalTotal}`
  if (coverage.test.failedBlocks > 0) line += ` failed-test-blocks=${coverage.test.failedBlocks}`
  if ((coverage.test.unresolvedBlocks ?? 0) > 0) line += ` test-unresolved=${coverage.test.unresolvedBlocks}`
  const desynced = desyncedFileCount(coverage.test)
  if (desynced > 0) line += ` test-desync=${desynced}`
  if (typeof coverage.scope === "string") line += ` scope=${coverage.scope}`
  return line
}

// nonCode/deleted never degrade the verdict: unprofiled files are outside the scan contract and deleted files have nothing to scan.
// pendingBlocks never degrade: runner-declared pending tests are honest non-execution, not extraction blindness.
export function coverageScopeIncomplete(coverage) {
  if (coverage === null || coverage === undefined) return false
  const nonDegrading = (coverage.files.skippedByReason.nonCode ?? 0) + (coverage.files.skippedByReason.deleted ?? 0)
  return (
    coverage.files.scanned === 0 ||
    coverage.files.skipped - nonDegrading > 0 ||
    coverage.rules.active < coverage.rules.total ||
    (coverage.test?.unextractedFiles ?? 0) > 0 ||
    (coverage.test?.failedBlocks ?? 0) > 0 ||
    (coverage.test?.unresolvedBlocks ?? 0) > 0 ||
    desyncedFileCount(coverage.test) > 0
  )
}

// RDJSON severity vocabulary has no advisory tier; review notes map to INFO.
const rdjsonSeverity = (sev) => (sev === "error" ? "ERROR" : sev === "warning" ? "WARNING" : "INFO")

export function toRdjson(findings, warnings = [], coverage = null) {
  const sorted = sortedFindings(capFindingsVolume(findings))
  const out = {
    source: { name: "stop-ai-slop", url: "https://github.com/WhiteBite/stop-ai-slop", rulesVersion: RULES_VERSION },
    diagnostics: sorted.map((f) => ({
      message: withReason(ruleMessageRaw(f.rule), f),
      location: { path: sanitizeRepoPath(f.rel), range: { start: { line: f.lineNo } } },
      code: { value: f.rule },
      ruleId: f.rule,
      severity: rdjsonSeverity(f.severity),
      ...(f.occurrenceCount > 1 ? { occurrenceCount: f.occurrenceCount, occurrences: f.occurrences ?? [] } : {}),
    })),
  }
  if (sorted.length > 0) {
    out.severity = sorted.some((f) => f.severity === "error")
      ? "ERROR"
      : sorted.some((f) => f.severity === "warning")
        ? "WARNING"
        : "INFO"
  }
  if (warnings.length > 0) out.warnings = warnings.map((w) => ({ ...w }))
  if (coverage !== null) out.coverage = coverage
  return JSON.stringify(out)
}

// SARIF result levels are error/warning/note; advisory maps to note.
const sarifLevel = (sev) => (sev === "advisory" ? "note" : sev)

export function toSarif(findings, warnings = [], coverage = null) {
  const sorted = sortedFindings(capFindingsVolume(findings))
  const driverRules = RULES.map((r) => ({
    id: r.id,
    shortDescription: { text: r.message },
    defaultConfiguration: { level: sarifLevel(r.severity) },
  }))
  const indexById = new Map(driverRules.map((r, i) => [r.id, i]))
  for (const f of sorted) {
    if (indexById.has(f.rule)) continue
    const hr = findHarnessRule(f.rule)
    indexById.set(f.rule, driverRules.length)
    driverRules.push({
      id: f.rule,
      shortDescription: { text: hr ? hr.message : f.rule },
      defaultConfiguration: { level: sarifLevel(hr ? hr.severity : f.severity) },
    })
  }
  return JSON.stringify(
    {
      $schema: "https://raw.githubusercontent.com/oasis-tcs/sarif-spec/master/Schemata/sarif-schema-2.1.0.json",
      version: "2.1.0",
      runs: [
        {
          tool: {
            driver: {
              name: "stop-ai-slop",
              version: toolVersion(),
              informationUri: "https://github.com/WhiteBite/stop-ai-slop",
              properties: { rulesVersion: RULES_VERSION },
              rules: driverRules,
            },
          },
          ...(coverage === null ? {} : { properties: { coverage } }),
          results: sorted.map((f) => {
            const region = { startLine: Math.max(1, f.lineNo || 1), startColumn: 1 }
            if (Array.isArray(f.lines) && f.lines.length > 1) region.endLine = region.startLine + f.lines.length - 1
            const res = {
              ruleId: f.rule,
              ruleIndex: indexById.get(f.rule),
              level: sarifLevel(f.severity),
              message: { text: withReason(ruleMessageRaw(f.rule), f) },
              partialFingerprints: { "stop-ai-slop/v2": resultFingerprint(f) },
              ...(f.occurrenceCount > 1 ? { properties: { occurrenceCount: f.occurrenceCount, occurrences: f.occurrences ?? [] } } : {}),
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: { uri: artifactUri(f.rel), uriBaseId: "SRCROOT" },
                    region,
                  },
                },
              ],
            }
            if (Array.isArray(f.related) && f.related.length > 0) {
              res.relatedLocations = f.related.map((relLoc, idx) => ({
                id: idx + 1,
                message: { text: sanitizeUntrustedFragment(relLoc.message || relLoc.rel, 200) },
                physicalLocation: {
                  artifactLocation: { uri: artifactUri(relLoc.rel), uriBaseId: "SRCROOT" },
                  region: { startLine: Math.max(1, relLoc.lineNo || 1), startColumn: 1 },
                },
              }))
            }
            return res
          }),
          ...(() => {
            const notifications = warnings.map((w) => ({
              level: "warning",
              message: { text: w.message },
              properties: w.detail === undefined ? { code: w.code } : { code: w.code, detail: w.detail },
            }))
            if (coverageScopeIncomplete(coverage)) {
              notifications.push({
                level: "warning",
                message: { text: T("sarifCoverageIncomplete") },
                properties: { code: "coverage-incomplete" },
              })
            }
            return notifications.length === 0 ? {} : { invocations: [{ executionSuccessful: true, toolExecutionNotifications: notifications }] }
          })(),
        },
      ],
    },
    null,
    2,
  )
}

// Visible scan-degradation block shared by the agent formats; machine consumers read rdjson/sarif.
function warningsBlock(warnings) {
  if (warnings.length === 0) return ""
  const lines = [T("scanWarningsHeader", warnings.length)]
  for (const w of warnings) lines.push(`! [${w.code}] ${sanitizeQuotedSnippet(w.message, 200)}${w.detail === undefined ? "" : ` — ${sanitizeQuotedSnippet(w.detail, 200)}`}`)
  return lines.join("\n") + "\n"
}

function appendCoverageLine(text, coverage) {
  return coverage === null || coverage === undefined ? text : `${text}\n${coverageLine(coverage)}`
}

export function toAgentFormat(findings, opts = {}) {
  const warnPrefix = warningsBlock(opts.warnings ?? [])
  findings = capFindingsVolume(findings)
  const maxItems = opts.maxItems ?? 5
  const strict = opts.strict === true
  const terse = opts.terse === true
  const ordered = [...findings].sort((a, b) => {
    const rank = (f) => (f.severity === "error" ? 0 : f.severity === "warning" ? 1 : 2)
    const sa = rank(a)
    const sb = rank(b)
    if (sa !== sb) return sa - sb
    if (a.rel !== b.rel) return a.rel < b.rel ? -1 : 1
    if (a.lineNo !== b.lineNo) return a.lineNo - b.lineNo
    return a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0
  })
  const errors = ordered.filter((f) => f.severity === "error").length
  const warnings = ordered.filter((f) => f.severity === "warning").length
  const advisories = ordered.length - errors - warnings
  const failed = strict ? ordered.some((f) => f.severity !== "advisory") : errors > 0
  if (ordered.length === 0) {
    const incomplete = coverageScopeIncomplete(opts.coverage)
    const pass = terse
      ? incomplete ? T("agentPassTerseScoped") : T("agentPassTerse")
      : incomplete ? T("agentPassCleanScoped") : T("agentPassClean")
    return appendCoverageLine(warnPrefix + pass, opts.coverage)
  }
  const status = failed ? "FAIL" : "WARN"
  if (terse) {
    const shown = ordered.slice(0, maxItems)
    const counts = [`${errors}E`, `${warnings}W`]
    if (advisories > 0) counts.push(`${advisories}A`)
    const lines = [`${status} ${counts.join(" ")}`, UNTRUSTED_NOTE]
    for (let i = 0; i < shown.length; i++) {
      const f = shown[i]
      const tag = f.severity === "error" ? "E" : f.severity === "warning" ? "W" : "A"
      const template = agentRuleTemplate(f.rule)
      const what = template.what === "" ? "" : T("agentWhatCompactLabel", sanitizeQuotedSnippet(template.what, 70))
      const evidence = agentEvidence(f)
      const patternTag = evidence === null ? "" : T(evidence.label, evidence.text)
      const occurrences = withOccurrences("", f, "agentOccurrencesSuffix")
      const fix = safeFixText(f, 70)
      const transform = transformInfo(f.rule, f)
      const tierTag = transform?.tier === undefined ? "" : ` tier=${transform.tier}`
      const actionTag = transform?.action === undefined ? "" : ` action=${transform.action}`
      lines.push(`${i + 1}. ${tag} [${f.rule}] ${sanitizeRepoPath(f.rel)}:${f.lineNo}${occurrences}${what}${patternTag}${tierTag}${actionTag}${fix ? ` -> ${fix}` : ""}`)
    }
    const hidden = ordered.length - shown.length
    if (hidden > 0) lines.push(`+${hidden} more`)
    return appendCoverageLine(warnPrefix + lines.join("\n"), opts.coverage)
  }
  const counts = T("agentCounts", errors, warnings, advisories)
  const out = [T("agentHarnessHeader", status, counts), UNTRUSTED_NOTE]
  const shown = ordered.slice(0, maxItems)
  for (let i = 0; i < shown.length; i++) {
    const f = shown[i]
    const sev = T("agentSeverityLabel", f.severity)
    const template = agentRuleTemplate(f.rule)
    const why = template.why
    const fix = f.fixHint ?? template.howToFix
    const hr = findHarnessRule(f.rule)
    const doNot =
      (hr ? harnessRuleField(hr, "doNot") : "") ||
T("agentDefaultDoNot")
    const ifBlocked =
      (hr ? harnessRuleField(hr, "ifBlocked") : "") ||
T("agentDefaultIfBlocked")
    out.push("")
    out.push(T("agentFindingHeader", i + 1, ordered.length, sev, f.rule, sanitizeRepoPath(f.rel), f.lineNo) + withOccurrences("", f, "agentOccurrencesSuffix"))
    const evidence = agentEvidence(f)
    const patternPart = evidence === null ? "" : T(evidence.label, evidence.text)
    out.push(T("agentWhatLabel", template.what + patternPart))
    if (f.picture) {
      out.push(T("agentGraphLabel"))
      out.push(stripControlChars(f.picture))
    }
    if (why) out.push(T("agentWhyLabel", why))
    if (fix) out.push(T("agentHowToFixLabel", safeFixText(f, 160)))
    const transform = transformInfo(f.rule, f)
    if (typeof transform?.tier === "string") out.push(T("agentTierLabel", transform.tier))
    if (typeof transform?.action === "string" && typeof transform?.guidance === "string") out.push(T("agentTransformLabel", transform.action, transform.guidance))
    if (typeof transform?.before === "string" && typeof transform?.after === "string") out.push(T("agentExampleLabel", transform.before, transform.after))
    out.push(T("agentDoNotLabel", doNot))
    out.push(T("agentIfBlockedLabel", ifBlocked))
  }
  const hidden = ordered.length - shown.length
  if (hidden > 0) {
    out.push("")
    out.push(T("agentHiddenMore", hidden))
  }
  return appendCoverageLine(warnPrefix + out.join("\n"), opts.coverage)
}

export function findingsToText(findings, strict = false, color = supportsColor(), warnings = [], coverage = null) {
  findings = capFindingsVolume(findings)
  const paint = createPaint(color)
  const lines = []
  if (warnings.length > 0) {
    lines.push(paint.yellow(T("scanWarningsHeader", warnings.length)))
    for (const w of warnings) lines.push(paint.yellow(`  [${w.code}] ${sanitizeQuotedSnippet(w.message, 200)}${w.detail === undefined ? "" : ` — ${sanitizeQuotedSnippet(w.detail, 200)}`}`))
  }
  for (const f of sortedFindings(findings)) {
    const sevTag =
      f.severity === "error" ? paint.red(`[${f.severity}]`) : f.severity === "warning" ? paint.yellow(`[${f.severity}]`) : paint.dim(`[${f.severity}]`)
    const loc = paint.bold(`${sanitizeRepoPath(f.rel)}:${f.lineNo}`)
    lines.push(`${loc} ${paint.cyan(f.rule)} ${sevTag} ${withOccurrences(withReason(ruleField(f.rule, "message"), f), f)}`)
    const instead = safeFixText(f)
    if (instead !== "") lines.push(paint.dim(`  ${T("gateInsteadLine", instead)}`))
    if (f.picture) lines.push(stripControlChars(f.picture))
  }
  const errors = findings.filter((f) => f.severity === "error").length
  if (findings.length === 0) lines.push(paint.green(T(coverageScopeIncomplete(coverage) ? "cleanScoped" : "clean")))
  else if (strict && errors === 0 && findings.some((f) => f.severity === "warning")) lines.push(paint.yellow(T("findingsStrict", findings.length)))
  else lines.push(errors > 0 ? paint.red(T("findingsCount", findings.length, errors)) : paint.yellow(T("findingsCount", findings.length, errors)))
  if (coverage !== null) lines.push(coverageLine(coverage))
  return lines.join("\n")
}

export function escapeAnnotationMessage(msg) {
  return msg.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A").replaceAll(":", "%3A")
}

// `:` and `,` are annotation property structure; an unescaped comma in a filename forges trailing metadata keys.
export function escapeAnnotationProperty(value) {
  return escapeAnnotationMessage(value).replaceAll(",", "%2C")
}

export function annotationsToText(findings, coverage = null, warnings = []) {
  findings = capFindingsVolume(findings)
  const lines = []
  for (const w of warnings) {
    const detail = w.detail === undefined ? "" : ` — ${sanitizeQuotedSnippet(w.detail, 200)}`
    lines.push(`::warning::${escapeAnnotationMessage(`[${w.code}] ${sanitizeQuotedSnippet(w.message, 200)}${detail}`)}`)
  }
  for (const f of sortedFindings(findings)) {
    const level = f.severity === "error" ? "error" : f.severity === "warning" ? "warning" : "notice"
    lines.push(`::${level} file=${escapeAnnotationProperty(sanitizeRepoPath(f.rel))},line=${f.lineNo}::${escapeAnnotationMessage(`${f.rule} ${withOccurrences(withReason(ruleField(f.rule, "message"), f), f)}`)}`)
  }
  if (coverage !== null) lines.push(`::notice::${escapeAnnotationMessage(coverageLine(coverage))}`)
  return lines.join("\n")
}

export function printFindings(findings, format = "text", strict = false, annotations = false, opts = {}) {
  // Scan-degradation warnings join the stdout payload so machine consumers see them.
  const warnings = opts.warnings ?? scanWarnings()
  const coverage = opts.coverage ?? null
  if (format === "json") {
    console.log(toRdjson(findings, warnings, coverage))
    return
  }
  if (format === "sarif") {
    console.log(toSarif(findings, warnings, coverage))
    return
  }
  if (format === "agent") {
    console.log(toAgentFormat(findings, { strict, terse: opts.terse === true, warnings, coverage }))
    return
  }
  if (annotations && (findings.length > 0 || coverage !== null || warnings.length > 0)) console.log(annotationsToText(findings, coverage, warnings))
  console.log(findingsToText(findings, strict, undefined, warnings, coverage))
}

// Advisory findings are review notes: they never fail the gate, not even under --strict.
export function failsGate(findings, strict) {
  return strict
    ? findings.some((f) => f.severity === "error" || f.severity === "warning")
    : findings.some((f) => f.severity === "error")
}

export function resolveRuleId(ruleId) {
  if (RULE_BY_ID.has(ruleId)) return ruleId
  if (findHarnessRule(ruleId) !== null) return ruleId
  for (const prefix of ["vend/", "integrity/", "arch/", "drift/", "clone/", "ui/", "prose/", "verify/", "context/"]) {
    const candidate = prefix + ruleId
    if (RULE_BY_ID.has(candidate) || findHarnessRule(candidate) !== null) return candidate
  }
  return null
}

export function explainText(ruleId) {
  const id = resolveRuleId(ruleId)
  if (id === null) return null
  const rule = RULE_BY_ID.get(id) ?? findHarnessRule(id)
  const lines = [
    `${rule.id} [${rule.severity}]`,
    T("explainMessageLabel", ruleField(id, "message")),
    T("explainWhyLabel", ruleField(id, "why")),
    T("explainInsteadLabel", ruleField(id, "instead")),
    T("explainWriteLabel", ruleField(id, "write")),
    T("explainIgnoreLabel", ruleField(id, "ignoreWhen")),
  ]
  const hr = findHarnessRule(id)
  if (hr !== null) {
    lines.push(T("explainDoNotLabel", harnessRuleField(hr, "doNot")))
    lines.push(T("explainIfBlockedLabel", harnessRuleField(hr, "ifBlocked")))
  }
  if (rule.diffOnly === true) lines.push(T("explainScopeDiffOnly"))
  return lines.join("\n")
}

export function cmdPolicy() {
  const lines = [T("gatePolicy")]
  for (const r of RULES) lines.push(`${r.id} [${r.severity}] ${rt(r.id, "message")}`)
  console.log(lines.join("\n"))
  return 0
}

export function cmdExplain(ruleId) {
  const text = explainText(ruleId)
  if (text === null) {
    const allIds = [...RULES.map((r) => r.id), ...HARNESS_RULES.map((r) => r.id)]
    console.error(T("unknownRule", ruleId, allIds.join(", ")))
    return 2
  }
  console.log(text)
  return 0
}
