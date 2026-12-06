import { execFileSync } from "node:child_process"
import { join, resolve } from "node:path"
import { readAuxText, writeAuxText } from "./file-state/aux-text.mjs"
import { GIT_OPTIONS, isProcessLimitError } from "../runtime/git.mjs"
import { parseUnambiguousJson } from "../gate/json.mjs"
import { sanitizeQuotedSnippet } from "../runtime/report.mjs"

export const DEFAULT_TREND_REL = ".stop-ai-slop/trend.jsonl"

const MAX_TREND_ENTRIES = 10000, MAX_TREND_LINE_BYTES = 64 * 1024
const COUNTS = ["slop", "integrity", "arch", "clones", "drift", "totalSloc"]

function validEntry(entry) {
  return entry !== null && typeof entry === "object" && !Array.isArray(entry) && entry.version === 1 &&
    ["timestamp", "sha", "branch"].every((key) => typeof entry[key] === "string" && entry[key].length <= 1024) &&
    COUNTS.every((key) => Number.isSafeInteger(entry[key]) && entry[key] >= 0) &&
    typeof entry.cloneDensityPct === "number" && Number.isFinite(entry.cloneDensityPct) && entry.cloneDensityPct >= 0 && entry.cloneDensityPct <= Number.MAX_SAFE_INTEGER
}

function parseHistory(text) {
  const entries = []
  for (const [index, line] of text.split("\n").entries()) {
    if (line.trim() === "") continue
    if (entries.length >= MAX_TREND_ENTRIES || Buffer.byteLength(line) > MAX_TREND_LINE_BYTES) throw new Error("trend history exceeds entry limits")
    let entry
    try { entry = parseUnambiguousJson(line) } catch { throw new Error(`invalid trend history at line ${index + 1}`) }
    if (!validEntry(entry)) throw new Error(`invalid trend history entry at line ${index + 1}`)
    entries.push(entry)
  }
  return entries
}

function displaySha(sha) {
  return sanitizeQuotedSnippet(sha.replace(/[\u0080-\u009f\u2028\u2029|]/g, " "), 80)
}

function gitInfo(root) {
  try {
    const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { ...GIT_OPTIONS, cwd: root, encoding: "utf8", maxBuffer: 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] }).trim()
    const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { ...GIT_OPTIONS, cwd: root, encoding: "utf8", maxBuffer: 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] }).trim()
    return { sha: sha || "nogit", branch: branch || "nogit" }
  } catch (error) {
    if (isProcessLimitError(error)) throw new Error(`trend git failed: ${error.message}`)
    return { sha: "nogit", branch: "nogit" }
  }
}

export function resolveTrendPath(root, customPath = null) {
  return customPath ? resolve(root, customPath) : join(root, DEFAULT_TREND_REL)
}

export function appendTrendEntry(root, metrics, customPath = null) {
  const file = resolveTrendPath(root, customPath)
  const { sha, branch } = gitInfo(root)
  const entry = {
    version: 1,
    timestamp: new Date().toISOString(),
    sha,
    branch,
    slop: metrics.slop ?? 0,
    integrity: metrics.integrity ?? 0,
    arch: metrics.arch ?? 0,
    clones: metrics.clones ?? 0,
    cloneDensityPct: Number((metrics.cloneDensityPct ?? 0).toFixed(2)),
    drift: metrics.drift ?? 0,
    totalSloc: metrics.totalSloc ?? 0,
  }
  const input = readAuxText(file, "trend history")
  const existing = input?.text ?? ""
  if (!validEntry(entry)) throw new Error("invalid trend metrics")
  if (parseHistory(existing).length >= MAX_TREND_ENTRIES) throw new Error("trend history exceeds entry limits")
  const text = existing + (existing && !existing.endsWith("\n") ? "\n" : "") + JSON.stringify(entry) + "\n"
  writeAuxText(file, input, text, "trend history", 0o666)
  return { file, entry }
}

export function readTrendHistory(filePath) {
  const input = readAuxText(filePath, "trend history")
  if (input === null) return []
  return parseHistory(input.text)
}

function fmtDelta(cur, prev) {
  if (prev === undefined) return ""
  const d = Number((cur - prev).toFixed(2))
  if (d === 0) return ""
  return d > 0 ? `(+${d})` : `(${d})`
}

export function formatTrendHistory(entries, format = "text") {
  if (format === "json") return JSON.stringify({ entries }, null, 2)
  if (entries.length === 0) return "slop-gate: trend history empty — run `--trend --record` to capture a snapshot"
  const tail = entries.slice(-15)
  const lines = ["SHA      | SLOP | INTG | ARCH | CLONE | DENS% | DRFT | SLOC"]
  for (let i = 0; i < tail.length; i++) {
    const e = tail[i]
    const prev = i > 0 ? tail[i - 1] : undefined
    lines.push(
      `${displaySha(e.sha).padEnd(8)} | ${String(e.slop).padStart(4)} | ${String(e.integrity).padStart(4)} | ${String(e.arch).padStart(4)} | ${String(e.clones).padStart(5)} | ${String(e.cloneDensityPct).padStart(5)} | ${String(e.drift).padStart(4)} | ${e.totalSloc}`,
    )
    if (i === tail.length - 1 && prev !== undefined) {
      const deltas = [
        `slop${fmtDelta(e.slop, prev.slop)}`,
        `integrity${fmtDelta(e.integrity, prev.integrity)}`,
        `arch${fmtDelta(e.arch, prev.arch)}`,
        `clones${fmtDelta(e.clones, prev.clones)}`,
        `density${fmtDelta(e.cloneDensityPct, prev.cloneDensityPct)}%`,
        `drift${fmtDelta(e.drift, prev.drift)}`,
      ].join(", ")
      lines.push(`delta vs ${displaySha(prev.sha)}: ${deltas}`)
    }
  }
  return lines.join("\n")
}
