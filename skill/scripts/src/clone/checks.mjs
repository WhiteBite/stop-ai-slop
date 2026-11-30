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

const BOILERPLATE_LINE_RE = /^(?:import\b|export\s+(?:type\s+)?\{|from\s+["']|package\s+\w|use\s+\w|#[a-z]|[\[\]{}(),;]+$)/

const KEYWORDS = new Set([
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

function windowFingerprint(slice) {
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
  return createHash("sha256").update(lines.join("\n")).digest("hex").slice(0, 16)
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
      const key = windowFingerprint(slice)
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
