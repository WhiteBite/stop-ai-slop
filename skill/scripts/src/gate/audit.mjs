import { homedir } from "node:os"
import { join } from "node:path"
import { T } from "../runtime/i18n.mjs"
import { sanitizeRepoPath, sanitizeUntrustedFragment } from "../runtime/report.mjs"
import { readAuxText, writeAuxText } from "../ops/file-state/aux-text.mjs"
import { parseHookObject } from "./json.mjs"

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
  for (const e of entries.slice(-limit)) {
    const rules = Array.isArray(e.rules) && e.rules.length > 0 ? ` [${e.rules.map((rule) => clean(rule)).join(",")}]` : ""
    console.log(`${clean(e.ts)} ${clean(e.verdict ?? e.event)} ${clean(e.tool)} ${sanitizeRepoPath(e.filePath ?? "")}${rules}`)
  }
  return 0
}
