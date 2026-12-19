import { homedir } from "node:os"
import { join } from "node:path"
import { T } from "../runtime/i18n.mjs"
import { sanitizeRepoPath, sanitizeUntrustedFragment } from "../runtime/report.mjs"
import { readAuxText, writeAuxText } from "../ops/file-state/aux-text.mjs"
import { parseHookObject } from "./json.mjs"
import { RULES } from "../rules.mjs"
import { HARNESS_RULES } from "../runtime/harness-rules.mjs"

const ROTATE_AT_BYTES = 512 * 1024
const KEEP_BYTES = 256 * 1024

export function auditLogPath() {
  return process.env.STOP_AI_SLOP_LOG ?? join(homedir(), ".config", "opencode", "logs", "comment-gate.jsonl")
}
function auditRecord(line) {
  const value = parseHookObject(line)
  if (typeof value.ts !== "string" || (typeof value.verdict !== "string" && typeof value.event !== "string")) throw new Error("invalid audit record")
  return value
}
function auditRecords(text) {
  if (text !== "" && !text.endsWith("\n")) throw new Error("incomplete audit record")
  const records = []
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue
    records.push(auditRecord(line))
  }
  return records
}

// Scan hit-counts are environmental evidence (CI machine vs laptop), not repo policy — env opt-in, never config.
export function scanAuditEnabled() {
  return process.env.STOP_AI_SLOP_SCAN_AUDIT === "1"
}

// D4 decay evidence: counts per rule per scan, no file paths, no line numbers, no content — the record must be safe to share out of CI.
export function scanHitRecord(mode, files, findings) {
  const hits = Object.create(null)
  for (const f of findings) {
    if (typeof f.rule !== "string") continue
    hits[f.rule] = (hits[f.rule] ?? 0) + 1
  }
  return { event: "scan", mode, files, findings: findings.length, hits }
}

export function appendScanAudit(mode, files, findings, path = auditLogPath()) {
  appendAudit(scanHitRecord(mode, files, findings), path)
}

// Universe for never-observed decay detection: rules that can fire in scan or diff scope (test layer is the only scan-active harness layer).
export function scanRuleUniverse() {
  return [...RULES.map((r) => r.id), ...HARNESS_RULES.filter((r) => r.layer === "test").map((r) => r.id)]
}

export function hitCountsFromEntries(entries, universe = scanRuleUniverse()) {
  const perRule = new Map()
  let scans = 0
  let files = 0
  const bump = (id, field, ts) => {
    let row = perRule.get(id)
    if (row === undefined) {
      row = { scanHits: 0, scans: 0, gateHits: 0, lastTs: "" }
      perRule.set(id, row)
    }
    if (field !== null) row[field]++
    if (typeof ts === "string" && ts > row.lastTs) row.lastTs = ts
    return row
  }
  for (const e of entries) {
    if (e?.event === "scan" && e.hits !== null && typeof e.hits === "object" && !Array.isArray(e.hits)) {
      scans++
      if (typeof e.files === "number" && Number.isFinite(e.files)) files += e.files
      for (const [id, count] of Object.entries(e.hits)) {
        if (typeof count !== "number" || !Number.isFinite(count) || count <= 0) continue
        const row = bump(id, null, e.ts)
        row.scanHits += count
        row.scans++
      }
      continue
    }
    if (e?.verdict === "blocked" && Array.isArray(e.rules)) {
      for (const id of e.rules) {
        if (typeof id === "string") bump(id, "gateHits", e.ts)
      }
    }
  }
  const neverObserved = universe.filter((id) => !perRule.has(id))
  return { scans, files, perRule, neverObserved }
}

export function appendAudit(entry, path = auditLogPath()) {
  try {
    const input = readAuxText(path, "audit log"), text = input?.text ?? ""
    auditRecords(text)
    const line = JSON.stringify({ ts: new Date().toISOString(), ...entry }) + "\n"
    auditRecord(line)
    let prior = text
    if (Buffer.byteLength(prior, "utf8") >= ROTATE_AT_BYTES) {
      const bytes = Buffer.from(prior, "utf8"), offset = bytes.indexOf(10, Math.max(0, bytes.length - KEEP_BYTES))
      prior = offset < 0 ? "" : bytes.subarray(offset + 1).toString("utf8")
    }
    writeAuxText(path, input, prior + line, "audit log")
  } catch {
    // Audit is best effort, but unsafe or changed files are never deliberately overwritten.
  }
}

export function cmdAudit(limit) {
  const path = auditLogPath()
  const input = readAuxText(path, "audit log")
  if (input === null) {
    console.log(T("auditEmpty"))
    return 0
  }
  const entries = auditRecords(input.text), counts = Object.create(null), unevalByTool = Object.create(null)
  // verdict/tool/rules are attacker-influenced through hook payloads, so they redact like other agent-facing fragments.
  const clean = (value, length = 200) => sanitizeUntrustedFragment(value, length)
  for (const e of entries) {
    const key = clean(e.verdict ?? e.event ?? "?")
    counts[key] = (counts[key] ?? 0) + 1
    if (e.verdict === "unevaluated") {
      const tool = clean(e.tool ?? "?")
      unevalByTool[tool] = (unevalByTool[tool] ?? 0) + 1
    }
  }
  console.log(T("auditSummary", clean(path), entries.length, Object.entries(counts).map(([k, v]) => `${k}: ${v}`).join(", ")))
  if (Object.keys(unevalByTool).length > 0) console.log(T("auditUnevaluatedByTool", Object.entries(unevalByTool).map(([k, v]) => `${k}: ${v}`).join(", ")))
  const hitCounts = hitCountsFromEntries(entries)
  if (hitCounts.scans > 0 || hitCounts.perRule.size > 0) {
    console.log(T("auditHitHeader", hitCounts.scans, hitCounts.files))
    const rows = [...hitCounts.perRule.entries()].sort((a, b) => b[1].scanHits + b[1].gateHits - (a[1].scanHits + a[1].gateHits))
    for (const [id, row] of rows) {
      console.log(T("auditHitLine", clean(id), row.scanHits, row.scans, row.gateHits, clean(row.lastTs.slice(0, 10) || "?")))
    }
    if (hitCounts.neverObserved.length > 0) console.log(T("auditHitNever", hitCounts.neverObserved.map((id) => clean(id)).join(", ")))
  }
  for (const e of entries.slice(-limit)) {
    const rules = Array.isArray(e.rules) && e.rules.length > 0 ? ` [${e.rules.map((rule) => clean(rule)).join(",")}]` : ""
    console.log(`${clean(e.ts)} ${clean(e.verdict ?? e.event)} ${clean(e.tool ?? e.mode ?? "")} ${sanitizeRepoPath(e.filePath ?? "")}${rules}`)
  }
  return 0
}
