import { createHash } from "node:crypto"
import { isExcludedPath, toRel } from "../paths.mjs"
import { PROFILES, PROSE_PROFILES, profileFor } from "../profiles.mjs"
import { makeLineClassifier } from "../classify.mjs"
import { readScannable } from "../diskio.mjs"
import { isGeneratedFile } from "../generated.mjs"
import { collectFiles } from "../git.mjs"
import { isTestFile } from "../integrity/checks.mjs"

export const DEFAULT_CLONE_MIN_LINES = 10

const NON_CODE_CLONE_PROFILES = new Set([
  ...PROSE_PROFILES,
  PROFILES.yaml,
  PROFILES.ini,
  PROFILES.properties,
  PROFILES.gherkin,
])

const BOILERPLATE_LINE_RE = /^(?:import\b|export\s+(?:type\s+)?\{|from\s+["']|package\s+\w|use\s+\w|#[a-z]|[\[\]{}(),;]+$)/

function normalizeCodeLine(raw) {
  return raw.trim().replace(/\s+/g, " ")
}

function extractNormalizedSloc(text, profile) {
  const lines = text.replaceAll("\r\n", "\n").split("\n")
  const classify = makeLineClassifier(profile)
  const out = []
  for (let i = 0; i < lines.length; i++) {
    if (classify(lines[i]) !== "code") continue
    const norm = normalizeCodeLine(lines[i])
    if (norm === "") continue
    out.push({ lineNo: i + 1, norm })
  }
  return out
}

function isTrivialWindow(slice) {
  let meaningful = 0
  let totalChars = 0
  const distinct = new Set()
  for (const item of slice) {
    distinct.add(item.norm)
    totalChars += item.norm.length
    if (!BOILERPLATE_LINE_RE.test(item.norm) && item.norm.length >= 6) meaningful++
  }
  if (meaningful < Math.ceil(slice.length * 0.6)) return true
  if (distinct.size < Math.ceil(slice.length * 0.5)) return true
  if (totalChars < slice.length * 14) return true
  return false
}

export function checkClones(paths, root, opts = {}) {
  const excludePaths = opts.excludePaths ?? []
  const genCtx = opts.genCtx ?? null
  const minLines = Math.max(4, opts.minLines ?? DEFAULT_CLONE_MIN_LINES)
  const changedFiles = opts.changedFiles instanceof Set ? opts.changedFiles : null
  const files = collectFiles(paths, root, excludePaths)

  const records = []
  for (const abs of files) {
    const rel = toRel(root, abs)
    if (isExcludedPath(rel, excludePaths) || isTestFile(rel)) continue
    const text = readScannable(abs)
    if (text === null || isGeneratedFile(rel, text, genCtx)) continue
    const profile = profileFor(rel)
    if (profile === null || NON_CODE_CLONE_PROFILES.has(profile)) continue
    const sloc = extractNormalizedSloc(text, profile)
    if (sloc.length >= minLines) records.push({ rel, sloc })
  }
  records.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))

  const seen = new Map()
  const rawClones = []

  for (const rec of records) {
    const { rel, sloc } = rec
    for (let i = 0; i <= sloc.length - minLines; i++) {
      const slice = sloc.slice(i, i + minLines)
      if (isTrivialWindow(slice)) continue
      const key = createHash("sha256")
        .update(slice.map((s) => s.norm).join("\n"))
        .digest("hex")
        .slice(0, 16)
      const first = seen.get(key)
      if (first === undefined) {
        seen.set(key, { rel, startIdx: i, lineNo: slice[0].lineNo, endLine: slice[slice.length - 1].lineNo })
        continue
      }
      if (first.rel === rel && i < first.startIdx + minLines) continue
      rawClones.push({
        rel,
        startIdx: i,
        lineNo: slice[0].lineNo,
        endLine: slice[slice.length - 1].lineNo,
        orig: first,
      })
    }
  }

  const merged = []
  for (const c of rawClones) {
    const prev = merged[merged.length - 1]
    if (
      prev !== undefined &&
      prev.rel === c.rel &&
      prev.orig.rel === c.orig.rel &&
      c.startIdx <= prev.lastStartIdx + 1
    ) {
      prev.lastStartIdx = c.startIdx
      prev.endLine = c.endLine
      prev.spanSloc++
    } else {
      merged.push({
        rel: c.rel,
        lineNo: c.lineNo,
        endLine: c.endLine,
        lastStartIdx: c.startIdx,
        spanSloc: minLines,
        orig: c.orig,
      })
    }
  }

  const findings = []
  for (const m of merged) {
    if (changedFiles !== null && !changedFiles.has(m.rel) && !changedFiles.has(m.orig.rel)) continue
    const targetRel = changedFiles !== null && !changedFiles.has(m.rel) ? m.orig.rel : m.rel
    const otherRel = targetRel === m.rel ? m.orig.rel : m.rel
    const targetLine = targetRel === m.rel ? m.lineNo : m.orig.lineNo
    const otherLine = targetRel === m.rel ? m.orig.lineNo : m.lineNo
    const spanCount = Math.max(1, (targetRel === m.rel ? m.endLine - m.lineNo : m.orig.endLine - m.orig.lineNo) + 1)
    findings.push({
      rel: targetRel,
      rule: "clone/block-dup",
      severity: "warning",
      lineNo: targetLine,
      lines: Array.from({ length: Math.min(spanCount, m.spanSloc) }, () => ""),
      reason: `${m.spanSloc}-SLOC duplicate of ${otherRel}:${otherLine}`,
      fixHint: `reuse or extract shared helper with ${otherRel}:${otherLine} instead of duplicating ${m.spanSloc} SLOC`,
      related: [{ rel: otherRel, lineNo: otherLine, message: `existing copy (${m.spanSloc} SLOC)` }],
    })
  }
  return findings
}
