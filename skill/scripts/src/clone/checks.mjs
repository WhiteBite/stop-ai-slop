import { createHash } from "node:crypto"
import { isExcludedPath, toRel } from "../runtime/paths.mjs"
import { PROFILES, PROSE_PROFILES, profileFor } from "../profiles.mjs"
import { makeLineClassifier } from "../runtime/classify.mjs"
import { readScannable } from "../runtime/diskio.mjs"
import { isGeneratedFile } from "../generated.mjs"
import { collectFiles } from "../runtime/git.mjs"
import { isTestFile } from "../integrity/checks.mjs"

export const DEFAULT_CLONE_MIN_LINES = 10

const NON_CODE_CLONE_PROFILES = new Set([
  ...PROSE_PROFILES,
  PROFILES.yaml,
  PROFILES.ini,
  PROFILES.properties,
  PROFILES.gherkin,
])

export const BOILERPLATE_LINE_RE = /^(?:import\b|export\s+(?:type\s+)?\{|from\s+["']|package\s+\w|use\s+\w|#[a-z]|[\[\]{}(),;]+$)/

export const KEYWORDS = new Set([
  "async", "await", "break", "case", "catch", "class", "const", "continue", "def", "default", "defer",
  "delete", "do", "elif", "else", "enum", "err", "except", "export", "extends", "false", "finally", "fn",
  "for", "from", "func", "function", "go", "if", "impl", "import", "in", "instanceof", "interface", "is",
  "lambda", "let", "loop", "match", "mod", "mut", "new", "nil", "none", "None", "not", "null", "of", "or",
  "package", "pass", "private", "protected", "pub", "public", "raise", "range", "return", "self", "Self",
  "static", "struct", "super", "switch", "this", "throw", "trait", "true", "True", "False", "try", "type",
  "typeof", "undefined", "use", "val", "var", "void", "where", "while", "with", "yield",
])

function tokenizeCodeLine(raw) {
  const tokens = []
  let i = 0
  while (i < raw.length) {
    const ch = raw[i]
    if (/\s/.test(ch)) {
      i++
      continue
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const q = ch
      i++
      while (i < raw.length) {
        if (raw[i] === "\\") i += 2
        else if (raw[i] === q) {
          i++
          break
        } else i++
      }
      tokens.push({ kind: "lit", val: "$S" })
      continue
    }
    if (/[0-9]/.test(ch)) {
      while (i < raw.length && /[0-9._xXa-fA-F]/.test(raw[i])) i++
      tokens.push({ kind: "lit", val: "$N" })
      continue
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i
      while (i < raw.length && /[\w$]/.test(raw[i])) i++
      const word = raw.slice(start, i)
      tokens.push(KEYWORDS.has(word) ? { kind: "kw", val: word } : { kind: "id", val: word })
      continue
    }
    tokens.push({ kind: "op", val: ch })
    i++
  }
  return tokens
}

function normalizeWindowLines(slice) {
  const idSlots = new Map()
  let nextSlot = 0
  const lines = []
  for (const item of slice) {
    const parts = []
    for (const tok of item.tokens) {
      if (tok.kind === "id") {
        let slot = idSlots.get(tok.val)
        if (slot === undefined) {
          slot = `$${nextSlot++}`
          idSlots.set(tok.val, slot)
        }
        parts.push(slot)
      } else {
        parts.push(tok.val)
      }
    }
    lines.push(parts.join(" "))
  }
  return lines
}

function windowFingerprint(slice) {
  return createHash("sha256").update(normalizeWindowLines(slice).join("\n")).digest("hex").slice(0, 16)
}

function extractNormalizedSloc(text, profile) {
  const lines = text.replaceAll("\r\n", "\n").split("\n")
  const classify = makeLineClassifier(profile)
  const out = []
  for (let i = 0; i < lines.length; i++) {
    if (classify(lines[i]) !== "code") continue
    const norm = lines[i].trim().replace(/\s+/g, " ")
    if (norm === "") continue
    const tokens = tokenizeCodeLine(norm)
    if (tokens.length === 0) continue
    out.push({ lineNo: i + 1, norm, tokens })
  }
  return out
}

function isTrivialWindow(slice) {
  let meaningful = 0
  let totalTokens = 0
  const distinct = new Set()
  const controlOps = new Set(["if", "for", "while", "switch", "match", "try", "catch", "return", "throw", "raise", "=>", "?", "&&", "||"])
  let logicHits = 0
  for (const item of slice) {
    distinct.add(item.norm)
    totalTokens += item.tokens.length
    if (!BOILERPLATE_LINE_RE.test(item.norm) && item.tokens.length >= 3) meaningful++
    if (item.tokens.some((t) => controlOps.has(t.val))) logicHits++
  }
  if (meaningful < Math.ceil(slice.length * 0.65)) return true
  if (distinct.size < Math.ceil(slice.length * 0.6)) return true
  if (totalTokens < slice.length * 4) return true
  if (logicHits < 2) return true
  return false
}

function detectCopyPasteDrift(records, minLines, exactKeys, changedFiles) {
  const half = Math.max(3, Math.floor(minLines / 2))
  const byHalf = new Map()
  const findings = []
  const reported = new Set()

  for (const rec of records) {
    const { rel, sloc } = rec
    for (let i = 0; i <= sloc.length - minLines; i++) {
      const slice = sloc.slice(i, i + minLines)
      if (isTrivialWindow(slice)) continue
      const fullKey = windowFingerprint(slice)
      if (exactKeys.has(fullKey)) continue
      const normLines = normalizeWindowLines(slice)
      const h1 = createHash("sha256").update(normLines.slice(0, half).join("\n")).digest("hex").slice(0, 12)
      const h2 = createHash("sha256").update(normLines.slice(minLines - half).join("\n")).digest("hex").slice(0, 12)
      const cur = { rel, startIdx: i, lineNo: slice[0].lineNo, fullKey, normLines }

      for (const anchorKey of [h1, h2]) {
        const bucket = byHalf.get(anchorKey)
        if (bucket !== undefined) {
          for (const prev of bucket) {
            if (prev.fullKey === fullKey) continue
            if (prev.rel === rel && Math.abs(prev.startIdx - i) < minLines) continue
            let diffCount = 0
            let firstDiffOffset = -1
            for (let k = 0; k < minLines; k++) {
              if (prev.normLines[k] !== normLines[k]) {
                diffCount++
                if (firstDiffOffset === -1) firstDiffOffset = k
                if (diffCount > 2) break
              }
            }
            if (diffCount >= 1 && diffCount <= 2) {
              if (changedFiles !== null && !changedFiles.has(rel) && !changedFiles.has(prev.rel)) continue
              const driftLine = slice[firstDiffOffset]?.lineNo ?? cur.lineNo
              const pairId = `${prev.rel}|${rel}|${driftLine}`
              if (reported.has(pairId)) continue
              reported.add(pairId)
              findings.push({
                rel,
                rule: "arch/copy-paste-drift",
                severity: "warning",
                lineNo: driftLine,
                lines: [slice[firstDiffOffset]?.norm ?? ""],
                reason: `${minLines}-SLOC near-duplicate of ${prev.rel}:${prev.lineNo} with ${diffCount} drifted line(s)`,
                fixHint: `check whether the ${diffCount}-line difference vs ${prev.rel}:${prev.lineNo} is a missed fix, then extract a shared helper`,
                related: [{ rel: prev.rel, lineNo: prev.lineNo, message: `near-twin (${diffCount} drifted line(s))` }],
              })
            }
          }
          if (bucket.length < 6) bucket.push(cur)
        } else {
          byHalf.set(anchorKey, [cur])
        }
      }
    }
  }
  return findings
}

export function computeCloneMetrics(paths, root, opts = {}) {
  const excludePaths = opts.excludePaths ?? []
  const genCtx = opts.genCtx ?? null
  const minLines = Math.max(4, opts.minLines ?? DEFAULT_CLONE_MIN_LINES)
  const changedFiles = opts.changedFiles instanceof Set ? opts.changedFiles : null
  const scan = opts.scanContext ?? null
  const files = scan?.codeFiles() ?? collectFiles(paths, root, excludePaths)

  const records = []
  let totalSloc = 0
  for (const abs of files) {
    const rel = scan?.logicalRel(abs) ?? toRel(root, abs)
    if (isExcludedPath(rel, excludePaths) || isTestFile(rel)) continue
    const text = scan ? scan.text(abs) : readScannable(abs)
    if (text === null || (scan ? scan.generated(abs, "logical") : isGeneratedFile(rel, text, genCtx))) continue
    const profile = profileFor(rel)
    if (profile === null || NON_CODE_CLONE_PROFILES.has(profile)) continue
    const sloc = extractNormalizedSloc(text, profile)
    totalSloc += sloc.length
    if (sloc.length >= minLines) records.push({ rel, sloc })
  }
  records.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))

  const seen = new Map()
  const exactKeys = new Set()
  const rawClones = []

  for (const rec of records) {
    const { rel, sloc } = rec
    for (let i = 0; i <= sloc.length - minLines; i++) {
      const slice = sloc.slice(i, i + minLines)
      if (isTrivialWindow(slice)) continue
      const key = windowFingerprint(slice)
      const first = seen.get(key)
      if (first === undefined) {
        seen.set(key, { rel, startIdx: i, lineNo: slice[0].lineNo, endLine: slice[slice.length - 1].lineNo })
        continue
      }
      if (first.rel === rel && i < first.startIdx + minLines) continue
      exactKeys.add(key)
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

  let duplicatedSloc = 0
  const findings = []
  for (const m of merged) {
    duplicatedSloc += m.spanSloc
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
  const nearFindings = opts.detectDrift === true ? detectCopyPasteDrift(records, minLines, exactKeys, changedFiles) : []
  const cloneDensityPct = totalSloc > 0 ? Math.min(100, (duplicatedSloc / totalSloc) * 100) : 0
  return { findings, nearFindings, totalSloc, duplicatedSloc, cloneDensityPct }
}

export function checkClones(paths, root, opts = {}) {
  const { findings, nearFindings } = computeCloneMetrics(paths, root, opts)
  return [...findings, ...nearFindings]
}
