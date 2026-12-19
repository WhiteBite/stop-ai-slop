import { createHash } from "node:crypto"
import { readFileSync, statSync } from "node:fs"
import { resolve } from "node:path"
import { T } from "../runtime/i18n.mjs"
import { neutralizeUntrustedText, sanitizeRepoPath, sanitizeQuotedSnippet } from "../runtime/report.mjs"

const MAX_IMPORT_BYTES = 8 * 1024 * 1024
const MAX_IMPORT_FINDINGS = 10000
const MAX_MESSAGE_CHARS = 500

// Imported severities reuse the internal vocabulary: error | warning | advisory.
const GENERIC_SEVERITY = {
  error: "error",
  fatal: "error",
  critical: "error",
  high: "error",
  warning: "warning",
  medium: "warning",
  moderate: "warning",
  note: "advisory",
  info: "advisory",
  low: "advisory",
  none: "advisory",
  advisory: "advisory",
}

// Keys are uppercased before lookup; `default` applies when the tool reports no usable severity.
const SEVERITY_BY_TOOL = {
  gitleaks: { default: "error" },
  zizmor: { default: "warning" },
  checkov: { FAILED: "error", UNKNOWN: "warning", PASSED: "advisory", default: "error" },
  trivy: { CRITICAL: "error", HIGH: "error", MEDIUM: "warning", LOW: "advisory", UNKNOWN: "advisory", default: "advisory" },
}

const SARIF_LEVEL = { ERROR: "error", WARNING: "warning", NOTE: "advisory", NONE: "advisory" }

// SARIF driver names observed in the wild -> companion tool slug used in ext/<tool>/ rule ids.
const SARIF_DRIVER_TOOLS = {
  trivy: "trivy",
  checkov: "checkov",
  checkovjson: "checkov",
  gitleaks: "gitleaks",
  zizmor: "zizmor",
  semgrep: "semgrep",
}

function severityFor(tool, raw) {
  const table = SEVERITY_BY_TOOL[tool]
  if (table === undefined) {
    return GENERIC_SEVERITY[String(raw ?? "").trim().toLowerCase()] ?? "warning"
  }
  if (raw === undefined || raw === null || String(raw).trim() === "") return table.default
  return table[String(raw).trim().toUpperCase()] ?? table.default
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function cleanRel(file) {
  if (typeof file !== "string") return null
  let p = file.replaceAll("\\", "/").trim()
  while (p.startsWith("./")) p = p.slice(2)
  if (p === "" || p.startsWith("/") || /^[A-Za-z]:\//.test(p)) return null
  const segs = p.split("/")
  if (segs.some((s) => s === "" || s === "." || s === "..")) return null
  return p
}

function cleanLine(line) {
  const n = Number(line)
  return Number.isInteger(n) && n >= 1 ? n : 1
}

// Unknown ext/ rule ids become the message verbatim: neutralize instruction shapes, then enforce the strict alphabet.
function cleanRuleId(id) {
  const s = String(id ?? "")
    .replaceAll(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .slice(0, 120)
  if (s === "") return "finding"
  const enforced = neutralizeUntrustedText(s).replaceAll(/[^A-Za-z0-9_.:/+@-]+/g, "-")
  const unfolded = enforced.replaceAll(/[-_./:+@]+/g, " ")
  // Hyphenated prose passes the alphabet; the separator-unfolded copy is retested, matches become opaque hashes.
  if (neutralizeUntrustedText(unfolded) !== unfolded) {
    return `rule-${createHash("sha256").update(enforced).digest("hex").slice(0, 12)}`
  }
  return enforced
}

function cleanMessage(message) {
  const s = String(message ?? "")
    .replaceAll(/[\u0000-\u001f\u007f]/g, " ")
    .replaceAll(/\s+/g, " ")
    .trim()
    .slice(0, MAX_MESSAGE_CHARS)
  return s
}

function normalizeFinding(tool, { file, line, ruleId, message, severity, resolvedSeverity }) {
  const rel = cleanRel(file)
  if (rel === null) return null
  const finding = {
    rel,
    lineNo: cleanLine(line),
    rule: `ext/${tool}/${cleanRuleId(ruleId)}`,
    severity: resolvedSeverity ?? severityFor(tool, severity),
  }
  const msg = cleanMessage(message)
  if (msg !== "") finding.reason = msg
  return finding
}

function firstDefined(...values) {
  for (const v of values) if (v !== undefined && v !== null && v !== "") return v
  return undefined
}

function sarifFindings(doc) {
  const findings = []
  for (const run of doc.runs ?? []) {
    if (!isObject(run) || !Array.isArray(run.results)) continue
    const driverName = run.tool?.driver?.name
    const tool = SARIF_DRIVER_TOOLS[String(driverName ?? "").toLowerCase()] ?? "sarif"
    const ruleLevels = new Map()
    for (const rule of run.tool?.driver?.rules ?? []) {
      if (isObject(rule) && typeof rule.id === "string") {
        const level = rule.defaultConfiguration?.level
        if (typeof level === "string") ruleLevels.set(rule.id, level)
      }
    }
    for (const res of run.results) {
      if (!isObject(res) || res.kind === "pass") continue
      const loc = res.locations?.[0]?.physicalLocation
      let uri = loc?.artifactLocation?.uri
      if (typeof uri === "string") {
        try {
          uri = decodeURIComponent(uri)
        } catch {
          // keep the raw uri; cleanRel rejects anything that is not a plain repo path
        }
      }
      const ruleId = firstDefined(res.ruleId, res.rule?.id, "result")
      const level = firstDefined(res.level, ruleLevels.get(res.ruleId), "warning")
      const message = isObject(res.message) ? firstDefined(res.message.text, res.message.markdown) : res.message
      const f = normalizeFinding(tool, {
        file: uri,
        line: loc?.region?.startLine,
        ruleId,
        message,
        resolvedSeverity: SARIF_LEVEL[String(level).toUpperCase()] ?? "warning",
      })
      if (f !== null) findings.push(f)
    }
  }
  return findings
}

function checkovFindings(doc) {
  const results = doc.results
  const items = [...(results.failed_checks ?? []), ...(results.unknown_checks ?? [])]
  const findings = []
  for (const item of items) {
    if (!isObject(item)) continue
    const file = firstDefined(item.repo_file_path, item.file_path, item.file_abs_path)
    const stripped = typeof file === "string" ? file.replace(/^\/+/, "") : file
    const range = item.file_line_range ?? item.file_line_range_start
    const line = Array.isArray(range) ? range[0] : range
    const f = normalizeFinding("checkov", {
      file: stripped,
      line,
      ruleId: firstDefined(item.check_id, item.bc_check_id, "check"),
      message: firstDefined(item.description, item.check_name, item.check_id),
      severity: firstDefined(item.check_result, "FAILED"),
    })
    if (f !== null) findings.push(f)
  }
  return findings
}

function looksLikeRepoPath(target) {
  return typeof target === "string" && !/\s/.test(target) && cleanRel(target) !== null
}

function trivyFindings(doc) {
  const findings = []
  for (const res of doc.Results ?? []) {
    if (!isObject(res)) continue
    const target = res.Target
    for (const v of res.Vulnerabilities ?? []) {
      if (!isObject(v)) continue
      const file = firstDefined(v.PkgPath, looksLikeRepoPath(target) ? target : undefined)
      const f = normalizeFinding("trivy", {
        file,
        line: 1,
        ruleId: firstDefined(v.VulnerabilityID, "vulnerability"),
        message: [v.PkgName, v.InstalledVersion, v.Title ?? v.Description].filter((s) => typeof s === "string" && s !== "").join(" "),
        severity: v.Severity,
      })
      if (f !== null) findings.push(f)
    }
    for (const m of res.Misconfigurations ?? []) {
      if (!isObject(m)) continue
      const file = firstDefined(looksLikeRepoPath(target) ? target : undefined)
      const f = normalizeFinding("trivy", {
        file,
        line: m.CauseMetadata?.StartLine,
        ruleId: firstDefined(m.ID, m.AVDID, "misconfiguration"),
        message: firstDefined(m.Title, m.Description, m.ID),
        severity: m.Severity,
      })
      if (f !== null) findings.push(f)
    }
  }
  return findings
}

function gitleaksItems(doc) {
  if (Array.isArray(doc)) return doc
  if (isObject(doc) && Array.isArray(doc.findings)) return doc.findings
  return null
}

function isGitleaksItems(items) {
  return items !== null && items.some((i) => isObject(i) && (typeof i.RuleID === "string" || typeof i.File === "string"))
}

function gitleaksFindings(items) {
  const findings = []
  for (const item of items) {
    if (!isObject(item)) continue
    const f = normalizeFinding("gitleaks", {
      file: firstDefined(item.File, item.Filename, item.file),
      line: firstDefined(item.StartLine, item.startLine, item.line),
      ruleId: firstDefined(item.RuleID, item.RuleId, item.rule_id, "secret"),
      // Match/Secret are deliberately not imported: reports must not echo leaked material.
      message: firstDefined(item.Description, item.Message, item.RuleID),
      severity: "error",
    })
    if (f !== null) findings.push(f)
  }
  return findings
}

function zizmorLocationFile(loc) {
  if (!isObject(loc)) return undefined
  return firstDefined(
    loc.file,
    loc.path,
    loc.filename,
    loc.concrete?.location?.file,
    loc.concrete?.location?.path,
    loc.symbolic?.primary?.location?.file,
    loc.symbolic?.primary?.location?.path,
  )
}

function zizmorLocationLine(loc) {
  if (!isObject(loc)) return undefined
  return firstDefined(
    loc.concrete?.location?.start_point?.row,
    loc.concrete?.location?.startLine,
    loc.symbolic?.primary?.location?.start_point?.row,
    loc.symbolic?.primary?.location?.startLine,
    loc.line,
  )
}

function zizmorFindings(doc) {
  const findings = []
  for (const item of doc.findings ?? []) {
    if (!isObject(item)) continue
    const locations = Array.isArray(item.locations) ? item.locations : []
    const file = firstDefined(item.file, item.path, item.filename, ...locations.map(zizmorLocationFile))
    const line = firstDefined(...locations.map(zizmorLocationLine), item.line)
    const f = normalizeFinding("zizmor", {
      file,
      line,
      ruleId: firstDefined(item.ident, item.id, item.rule_id, "finding"),
      message: firstDefined(item.desc, item.description, item.message),
      severity: item.determinations?.severity ?? item.severity,
    })
    if (f !== null) findings.push(f)
  }
  return findings
}

const GENERIC_FILE_KEYS = ["file", "path", "filename", "filePath", "file_path", "File", "Filename", "Target", "artifactLocation"]
const GENERIC_LINE_KEYS = ["line", "lineNo", "startLine", "start_line", "StartLine", "line_start", "start", "row"]
const GENERIC_RULE_KEYS = ["ruleId", "rule_id", "id", "check_id", "ID", "VulnerabilityID", "RuleID", "ident", "code", "rule"]
const GENERIC_MESSAGE_KEYS = ["message", "Message", "description", "desc", "Description", "Title", "title", "msg", "summary"]
const GENERIC_SEVERITY_KEYS = ["severity", "level", "check_result", "status"]

function pickField(item, keys) {
  for (const key of keys) {
    const v = item[key]
    if (v !== undefined && v !== null && v !== "") {
      if (key === "artifactLocation" && isObject(v)) return v.uri
      if (key === "code" && isObject(v)) return firstDefined(v.value, v.name)
      if (key === "rule" && isObject(v)) return firstDefined(v.id, v.name)
      if (typeof v === "object") continue
      return v
    }
  }
  return undefined
}

function genericFindings(doc) {
  const items = Array.isArray(doc)
    ? doc
    : isObject(doc)
      ? ["findings", "results", "diagnostics", "issues", "violations"].map((k) => doc[k]).find(Array.isArray) ?? []
      : []
  const findings = []
  for (const item of items) {
    if (!isObject(item)) continue
    let file = pickField(item, GENERIC_FILE_KEYS)
    if (file === undefined && Array.isArray(item.locations) && item.locations.length > 0) {
      file = item.locations[0]?.physicalLocation?.artifactLocation?.uri ?? item.locations[0]?.file ?? item.locations[0]?.path
    }
    let line = pickField(item, GENERIC_LINE_KEYS)
    if (line === undefined && Array.isArray(item.locations) && item.locations.length > 0) {
      line = item.locations[0]?.physicalLocation?.region?.startLine ?? item.locations[0]?.startLine ?? item.locations[0]?.line
    }
    const f = normalizeFinding("json", {
      file,
      line,
      ruleId: pickField(item, GENERIC_RULE_KEYS),
      message: pickField(item, GENERIC_MESSAGE_KEYS),
      severity: pickField(item, GENERIC_SEVERITY_KEYS),
    })
    if (f !== null) findings.push(f)
  }
  return findings
}

export function parseImportReport(text, label = "import") {
  let doc
  try {
    doc = JSON.parse(text)
  } catch (error) {
    throw new Error(T("importNotJson", label, sanitizeQuotedSnippet(error instanceof Error ? error.message : String(error), 120)))
  }
  let tool = "json"
  let findings = []
  if (isObject(doc) && doc.version === "2.1.0" && Array.isArray(doc.runs)) {
    findings = sarifFindings(doc)
    tool = "sarif"
  } else if (isObject(doc) && isObject(doc.results) && (Array.isArray(doc.results.failed_checks) || Array.isArray(doc.results.passed_checks))) {
    findings = checkovFindings(doc)
    tool = "checkov"
  } else if (isObject(doc) && Array.isArray(doc.Results) && doc.Results.some((r) => isObject(r) && (Array.isArray(r.Vulnerabilities) || Array.isArray(r.Misconfigurations)))) {
    findings = trivyFindings(doc)
    tool = "trivy"
  } else {
    const gitleaks = gitleaksItems(doc)
    if (isGitleaksItems(gitleaks)) {
      findings = gitleaksFindings(gitleaks)
      tool = "gitleaks"
    } else if (isObject(doc) && Array.isArray(doc.findings) && doc.findings.some((i) => isObject(i) && (typeof i.ident === "string" || isObject(i.determinations)))) {
      findings = zizmorFindings(doc)
      tool = "zizmor"
    } else {
      findings = genericFindings(doc)
      if (findings.length === 0) {
        const hasContainer =
          Array.isArray(doc) ||
          (isObject(doc) && ["findings", "results", "diagnostics", "issues", "violations"].some((k) => Array.isArray(doc[k])))
        if (!hasContainer) {
          throw new Error(T("importUnknownFormat", label))
        }
      }
    }
  }
  if (findings.length > MAX_IMPORT_FINDINGS) findings = findings.slice(0, MAX_IMPORT_FINDINGS)
  return { tool, findings }
}

export function loadMergedImportFindings(root, config, importPaths) {
  const paths = [...importPaths.map((p) => resolve(p))]
  for (const p of config?.importReports ?? []) paths.push(resolve(root, p))
  return paths.length === 0 ? [] : loadImportFindings(paths)
}

export function loadImportFindings(paths) {
  const findings = []
  for (const input of paths) {
    const abs = resolve(input)
    let size
    try {
      const st = statSync(abs)
      if (!st.isFile()) throw new Error(T("importNotRegularFile"))
      size = st.size
    } catch (error) {
      throw new Error(T("importReadFailed", sanitizeRepoPath(input), sanitizeQuotedSnippet(error instanceof Error ? error.message : String(error), 120)))
    }
    if (size > MAX_IMPORT_BYTES) throw new Error(T("importTooLarge", sanitizeRepoPath(input), MAX_IMPORT_BYTES))
    let text
    try {
      text = readFileSync(abs, "utf8")
    } catch (error) {
      throw new Error(T("importReadFailed", sanitizeRepoPath(input), sanitizeQuotedSnippet(error instanceof Error ? error.message : String(error), 120)))
    }
    const { findings: parsed } = parseImportReport(text, sanitizeRepoPath(input))
    findings.push(...parsed)
    if (findings.length > MAX_IMPORT_FINDINGS) throw new Error(T("importTooManyFindings", MAX_IMPORT_FINDINGS))
  }
  return findings
}
