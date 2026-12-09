import { createHash } from "node:crypto"
import { RULES, RULE_BY_ID } from "../rules.mjs"
import { HARNESS_RULES, findHarnessRule, harnessRuleField } from "./harness-rules.mjs"
import { fingerprint } from "../baseline.mjs"
import { createPaint, supportsColor } from "./picture.mjs"
import { T, currentLang, rt } from "./i18n.mjs"
import { packageVersion } from "./version.mjs"

export function sanitizeQuotedSnippet(text, maxLen = 80) {
  let clean = ""
  for (const ch of String(text ?? "")) {
    const cp = ch.codePointAt(0)
    if (cp === 0x09 || cp === 0x0a || cp === 0x0d) {
      clean += " "
      continue
    }
    if (
      cp < 0x20 ||
      cp === 0x7f ||
      (cp >= 0x200b && cp <= 0x200f) ||
      cp === 0x2060 ||
      cp === 0xfeff ||
      (cp >= 0x202a && cp <= 0x202e) ||
      (cp >= 0x2066 && cp <= 0x2069) ||
      (cp >= 0xe0000 && cp <= 0xe007f) ||
      (cp >= 0xe0100 && cp <= 0xe01ef)
    ) {
      continue
    }
    clean += ch
  }
  const collapsed = clean.replace(/\s+/g, " ").trim()
  if (collapsed.length <= maxLen) return collapsed
  return collapsed.slice(0, Math.max(1, maxLen - 3)).trimEnd() + "..."
}

export function sortedFindings(findings) {
  return [...findings].sort((a, b) => (a.rel === b.rel ? a.lineNo - b.lineNo : a.rel < b.rel ? -1 : 1))
}

const withReason = (msg, f) => {
  if (f.reason === undefined) return msg
  const reason = sanitizeQuotedSnippet(f.reason, 80)
  return msg === "" ? reason : `${msg} (${reason})`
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

export function artifactUri(rel) {
  return String(rel)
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

// RDJSON severity vocabulary has no advisory tier; review notes map to INFO.
const rdjsonSeverity = (sev) => (sev === "error" ? "ERROR" : sev === "warning" ? "WARNING" : "INFO")

export function toRdjson(findings) {
  const sorted = sortedFindings(findings)
  const out = {
    source: { name: "stop-ai-slop", url: "https://github.com/WhiteBite/stop-ai-slop" },
    diagnostics: sorted.map((f) => ({
      message: withReason(ruleMessageRaw(f.rule), f),
      location: { path: f.rel, range: { start: { line: f.lineNo } } },
      code: { value: f.rule },
      ruleId: f.rule,
      severity: rdjsonSeverity(f.severity),
    })),
  }
  if (sorted.length > 0) {
    out.severity = sorted.some((f) => f.severity === "error")
      ? "ERROR"
      : sorted.some((f) => f.severity === "warning")
        ? "WARNING"
        : "INFO"
  }
  return JSON.stringify(out)
}

// SARIF result levels are error/warning/note; advisory maps to note.
const sarifLevel = (sev) => (sev === "advisory" ? "note" : sev)

export function toSarif(findings) {
  const sorted = sortedFindings(findings)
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
              rules: driverRules,
            },
          },
          results: sorted.map((f) => {
            const region = { startLine: Math.max(1, f.lineNo || 1), startColumn: 1 }
            if (Array.isArray(f.lines) && f.lines.length > 1) region.endLine = region.startLine + f.lines.length - 1
            const res = {
              ruleId: f.rule,
              ruleIndex: indexById.get(f.rule),
              level: sarifLevel(f.severity),
              message: { text: withReason(ruleMessageRaw(f.rule), f) },
              partialFingerprints: { "stop-ai-slop/v2": resultFingerprint(f) },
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
                message: { text: relLoc.message ?? relLoc.rel },
                physicalLocation: {
                  artifactLocation: { uri: artifactUri(relLoc.rel), uriBaseId: "SRCROOT" },
                  region: { startLine: Math.max(1, relLoc.lineNo || 1), startColumn: 1 },
                },
              }))
            }
            return res
          }),
        },
      ],
    },
    null,
    2,
  )
}

export function toAgentFormat(findings, opts = {}) {
  const maxItems = opts.maxItems ?? 5
  const strict = opts.strict === true
  const terse = opts.terse === true
  const en = currentLang() === "en"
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
    return terse ? "PASS 0" : "STOP-AI-SLOP HARNESS [PASS] — 0 findings."
  }
  const status = failed ? "FAIL" : "WARN"
  if (terse) {
    const shown = ordered.slice(0, maxItems)
    const counts = [`${errors}E`, `${warnings}W`]
    if (advisories > 0) counts.push(`${advisories}A`)
    const lines = [`${status} ${counts.join(" ")}`]
    for (let i = 0; i < shown.length; i++) {
      const f = shown[i]
      const tag = f.severity === "error" ? "E" : f.severity === "warning" ? "W" : "A"
      const reason = f.reason ? ` | ${sanitizeQuotedSnippet(f.reason, 60)}` : ""
      const fix = sanitizeQuotedSnippet(f.fixHint ?? ruleField(f.rule, "instead"), 70)
      lines.push(`${i + 1}. ${tag} [${f.rule}] ${f.rel}:${f.lineNo}${reason}${fix ? ` -> ${fix}` : ""}`)
    }
    const hidden = ordered.length - shown.length
    if (hidden > 0) lines.push(`+${hidden} more`)
    return lines.join("\n")
  }
  const counts = `${errors} error(s), ${warnings} warning(s)${advisories > 0 ? `, ${advisories} advisory` : ""}`
  const out = [`STOP-AI-SLOP HARNESS [${status}] — ${counts}`]
  const shown = ordered.slice(0, maxItems)
  for (let i = 0; i < shown.length; i++) {
    const f = shown[i]
    const sev = f.severity === "error" ? "ERROR" : f.severity === "warning" ? "WARN" : "ADVISORY"
    const why = ruleField(f.rule, "why")
    const fix = f.fixHint ?? ruleField(f.rule, "instead")
    const hr = findHarnessRule(f.rule)
    const doNot =
      (hr ? harnessRuleField(hr, "doNot") : "") ||
      (en
        ? "Do not rephrase the slop comment or add a blind ignore directive to bypass this rule."
        : "Не перефразируйте мусорный комментарий и не добавляйте слепое подавление ради обхода.")
    const ifBlocked =
      (hr ? harnessRuleField(hr, "ifBlocked") : "") ||
      (en
        ? "If this finding blocks a required invariant, pause and ask the user instead of working around the gate."
        : "Если правило мешает обязательному требованию, остановитесь и спросите пользователя вместо обхода.")
    out.push("")
    out.push(`[${i + 1}/${ordered.length}] ${sev} [${f.rule}] ${f.rel}:${f.lineNo}`)
    out.push(`MSG: ${withReason(ruleField(f.rule, "message"), f)}`)
    if (f.picture) {
      out.push("GRAPH:")
      out.push(f.picture)
    }
    if (why) out.push(`WHY: ${why}`)
    if (fix) out.push(`FIX: ${fix}`)
    out.push(`DO NOT: ${doNot}`)
    out.push(`IF BLOCKED: ${ifBlocked}`)
  }
  const hidden = ordered.length - shown.length
  if (hidden > 0) {
    out.push("")
    out.push(
      en
        ? `... +${hidden} more finding(s) hidden to protect context budget; fix the above first and re-run.`
        : `... ещё ${hidden} находок скрыто для экономии контекста; исправьте верхние и перезапустите проверку.`,
    )
  }
  return out.join("\n")
}

export function findingsToText(findings, strict = false, color = supportsColor()) {
  const paint = createPaint(color)
  const lines = []
  for (const f of sortedFindings(findings)) {
    const sevTag =
      f.severity === "error" ? paint.red(`[${f.severity}]`) : f.severity === "warning" ? paint.yellow(`[${f.severity}]`) : paint.dim(`[${f.severity}]`)
    const loc = paint.bold(`${f.rel}:${f.lineNo}`)
    lines.push(`${loc} ${paint.cyan(f.rule)} ${sevTag} ${withReason(ruleField(f.rule, "message"), f)}`)
    const instead = f.fixHint ?? ruleField(f.rule, "instead")
    if (instead !== "") lines.push(paint.dim(`  instead: ${instead}`))
    if (f.picture) lines.push(f.picture)
  }
  const errors = findings.filter((f) => f.severity === "error").length
  if (findings.length === 0) lines.push(paint.green(T("clean")))
  else if (strict && errors === 0 && findings.some((f) => f.severity === "warning")) lines.push(paint.yellow(T("findingsStrict", findings.length)))
  else lines.push(errors > 0 ? paint.red(T("findingsCount", findings.length, errors)) : paint.yellow(T("findingsCount", findings.length, errors)))
  return lines.join("\n")
}

export function escapeAnnotationMessage(msg) {
  return msg.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A").replaceAll(":", "%3A")
}

export function annotationsToText(findings) {
  const lines = []
  for (const f of sortedFindings(findings)) {
    const level = f.severity === "error" ? "error" : f.severity === "warning" ? "warning" : "notice"
    lines.push(`::${level} file=${f.rel},line=${f.lineNo}::${escapeAnnotationMessage(`${f.rule} ${withReason(ruleField(f.rule, "message"), f)}`)}`)
  }
  return lines.join("\n")
}

export function printFindings(findings, format = "text", strict = false, annotations = false, opts = {}) {
  if (format === "json") {
    console.log(toRdjson(findings))
    return
  }
  if (format === "sarif") {
    console.log(toSarif(findings))
    return
  }
  if (format === "agent") {
    console.log(toAgentFormat(findings, { strict, terse: opts.terse === true }))
    return
  }
  if (annotations && findings.length > 0) console.log(annotationsToText(findings))
  console.log(findingsToText(findings, strict))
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
  for (const prefix of ["vend/", "integrity/", "arch/", "drift/", "clone/", "ui/", "prose/", "verify/", "epistemic/", "context/", "mcp/"]) {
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
    `Message: ${ruleField(id, "message")}`,
    `Why: ${ruleField(id, "why")}`,
    `Instead of: ${ruleField(id, "instead")}`,
    `Write: ${ruleField(id, "write")}`,
    `Ignore it when: ${ruleField(id, "ignoreWhen")}`,
  ]
  const hr = findHarnessRule(id)
  if (hr !== null) {
    lines.push(`Do not: ${harnessRuleField(hr, "doNot")}`)
    lines.push(`If blocked: ${harnessRuleField(hr, "ifBlocked")}`)
  }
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
