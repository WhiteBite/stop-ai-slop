import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { dirname, join, resolve } from "node:path"

export const DEFAULT_TREND_REL = ".stop-ai-slop/trend.jsonl"

function gitInfo(root) {
  try {
    const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
    const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
    return { sha: sha || "nogit", branch: branch || "nogit" }
  } catch {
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
  mkdirSync(dirname(file), { recursive: true })
  appendFileSync(file, JSON.stringify(entry) + "\n")
  return { file, entry }
}

export function readTrendHistory(filePath) {
  if (!existsSync(filePath)) return []
  const out = []
  for (const line of readFileSync(filePath, "utf8").split("\n")) {
    const t = line.trim()
    if (!t.startsWith("{")) continue
    try {
      out.push(JSON.parse(t))
    } catch {
      continue
    }
  }
  return out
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
      `${String(e.sha).padEnd(8)} | ${String(e.slop).padStart(4)} | ${String(e.integrity).padStart(4)} | ${String(e.arch).padStart(4)} | ${String(e.clones).padStart(5)} | ${String(e.cloneDensityPct).padStart(5)} | ${String(e.drift).padStart(4)} | ${e.totalSloc}`,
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
      lines.push(`delta vs ${prev.sha}: ${deltas}`)
    }
  }
  return lines.join("\n")
}
