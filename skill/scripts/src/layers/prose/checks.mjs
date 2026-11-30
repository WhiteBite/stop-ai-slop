import { basename } from "node:path"
import { deflateRawSync } from "node:zlib"
import { CLI_SKIPPED_SEGMENTS } from "../../profiles.mjs"
import { collectMatchingFiles, toRel } from "../../runtime/paths.mjs"
import { readScannable } from "../../runtime/diskio.mjs"
import { isGeneratedFile } from "../../generated.mjs"

export const PROSE_EXT_RE = /\.(?:md|mdx|txt|rst)$/i
export const CHANGELOG_FILE_RE = /(?:^|\/)(?:changelog|history|releases)(?:\.[a-z]+)?\.md$/i

export const ALLOW_PROSE_RE = /(?:slop-allow\s*:\s*([^->*\n]+)|stop-ai-slop-ignore-(?:line|next-line|file)(?:\s+([a-z0-9_/, -]+))?)/i

export const DIFF_ANCHORED_RE = /\b(?:was\s+refactored\s+to\s+replace|has\s+been\s+refactored\s+to\s+replace|previously\s+used\s+instead\s+of|no\s+longer\s+relies\s+on\s+the\s+old|replaced\s+the\s+legacy\s+implementation\s+with)\b|(?:ранее\s+использовал(?:ось|ась|ся|ись)\s+вместо|было\s+переработано\s+вместо|вместо\s+старой\s+реализации)/i

export const EN_RHETORIC_PATTERNS = [
  { tag: "binary-contrast", re: /\b(?:it'?s|this\s+is)\s+not\s+just\s+[^.!?\n]{3,60}\s*(?:—|--|–|,)\s*it'?s\s+/i },
  { tag: "not-only-but-also", re: /\bnot\s+only\s+does\s+it\s+[^.!?\n]{3,70},\s+(?:it\s+also|but\s+it\s+also)\b/i },
  { tag: "throat-clearing", re: /\b(?:it\s+is\s+worth\s+noting\s+that|in\s+today'?s\s+fast-paced\s+\w+|let'?s\s+(?:dive|delve)\s+into|let\s+us\s+(?:dive|delve)\s+into)\b/i },
  { tag: "fake-profound-closer", re: /\b(?:in\s+conclusion,\s+this\s+paves\s+the\s+way|only\s+time\s+will\s+tell|represents\s+a\s+paradigm\s+shift|stands\s+as\s+a\s+testament\s+to)\b/i },
  { tag: "unsourced-weasel", re: /\b(?:experts\s+agree\s+that|industry\s+leaders\s+(?:agree|note)\s+that|studies\s+have\s+shown\s+that)\b/i },
]

export const RU_RHETORIC_PATTERNS = [
  { tag: "ru-kancelyarit", re: /(?:стоит\s+отметить,\s+что\s+данн|в\s+рамках\s+реализации\s+данн|ключевым\s+аспектом\s+является|в\s+современном\s+мире\s+технологий|давайте\s+погрузимся\s+в|подводя\s+итоги,\s+можно\s+(?:отметить|сказать)|является\s+критически\s+важным\s+для)/i },
  { tag: "ru-triad-negation", re: /(?:это\s+не\s+просто\s+[^.!?\n]{3,60}\s*(?:—|--|–)\s*это\s+)/i },
]

export const HYPE_WORDS_RE = /\b(?:seamless|seamlessly|robust|comprehensive|streamlined|elevate|empower|leverage|effortless|cutting-edge|game-changer)\b|(?:обеспечивает\s+максимальную|позволяет\s+эффективно|комплексный\s+подход|повышает\s+эффективность)/gi

export const PR_TEMPLATE_RE = /\[(?:describe\s+changes|insert\s+summary|add\s+description)[^\]]*\]|^\s*(?:TBD|TODO:\s*fill\s+PR)\s*$/i
export const PR_FILLER_RE = /\b(?:this\s+pr\s+makes\s+various\s+improvements|updated\s+files\s+as\s+requested|various\s+bug\s+fixes\s+and\s+improvements|comprehensive\s+overhaul\s+of)\b/i
export const PR_UNVERIFIED_PASS_RE = /\ball\s+tests\s+pass(?:ed|ing)?\b/i
export const PR_CMD_EVIDENCE_RE = /```|`[^`]*(?:test|jest|vitest|pytest|cargo|npm|node|go\s+test|selftest)[^`]*`|\b(?:npm\s+test|pytest|cargo\s+test|go\s+test|vitest|jest|--self-test)\b/i

export function isProseFile(rel) {
  return PROSE_EXT_RE.test(String(rel).replaceAll("\\", "/"))
}

export function collectProseFiles(paths, root, excludePaths = []) {
  return collectMatchingFiles(paths, root, isProseFile, excludePaths, CLI_SKIPPED_SEGMENTS)
}

function maskProseLine(line, protectTerms = []) {
  let out = line
    .replace(/`[^`]*`/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/«[^»]{1,120}»/g, " ")
    .replace(/"[^"\n]{1,120}"/g, " ")
  for (const term of protectTerms) {
    if (!term) continue
    out = out.split(term).join(" ")
  }
  return out
}

function parseAllow(line) {
  const m = ALLOW_PROSE_RE.exec(line ?? "")
  if (m === null) return null
  const body = (m[1] ?? m[2] ?? "").trim()
  if (body === "") return new Set(["*"])
  return new Set(body.split(/[\s,]+/).filter(Boolean))
}

function isAllowedLine(lines, idx, ruleId, fileAllows) {
  if (fileAllows.has("*") || fileAllows.has(ruleId)) return true
  const cur = parseAllow(lines[idx])
  if (cur !== null && (cur.has("*") || cur.has(ruleId))) return true
  if (idx > 0) {
    const prev = parseAllow(lines[idx - 1])
    if (prev !== null && (prev.has("*") || prev.has(ruleId))) return true
  }
  return false
}

function computeRhythmFindings(rel, proseLines) {
  const text = proseLines.join("\n").trim()
  const words = text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? []
  if (words.length < 150) return []
  const findings = []
  const pushRhythm = (reason) => {
    findings.push({ rel, rule: "prose/rhythm-monotony", severity: "warning", lineNo: 1, lines: [proseLines[0] ?? ""], reason })
  }

  const sentences = text
    .split(/[.!?]+(?:\s+|$)/)
    .map((s) => (s.match(/[\p{L}\p{N}]+/gu) ?? []).length)
    .filter((n) => n >= 4)
  if (sentences.length >= 8) {
    const mean = sentences.reduce((a, b) => a + b, 0) / sentences.length
    const variance = sentences.reduce((a, b) => a + (b - mean) ** 2, 0) / sentences.length
    const cv = mean > 0 ? Math.sqrt(variance) / mean : 1
    if (cv < 0.22) pushRhythm(`uniform sentence cadence (CV=${cv.toFixed(2)} < 0.22 across ${sentences.length} sentences)`)
  }

  const lowerWords = words.map((w) => w.toLowerCase())
  const win = 50
  if (lowerWords.length >= win * 2) {
    let sumTtr = 0
    const windows = lowerWords.length - win + 1
    for (let i = 0; i < windows; i++) {
      const uniq = new Set(lowerWords.slice(i, i + win))
      sumTtr += uniq.size / win
    }
    const mattr = sumTtr / windows
    if (mattr < 0.55) pushRhythm(`low lexical diversity (MATTR-50=${mattr.toFixed(2)} < 0.55)`)
  }

  const paras = text
    .split(/\n\s*\n/)
    .map((p) => (p.match(/[\p{L}\p{N}]+/gu) ?? []).length)
    .filter((n) => n >= 25)
  for (let i = 0; i + 2 < paras.length; i++) {
    const trio = [paras[i], paras[i + 1], paras[i + 2]]
    if (Math.max(...trio) - Math.min(...trio) <= 2) {
      pushRhythm(`3+ consecutive symmetric paragraphs (${trio.join("/")} words)`)
      break
    }
  }

  const buf = Buffer.from(text, "utf8")
  if (buf.length >= 600) {
    const ratio = deflateRawSync(buf).length / buf.length
    if (ratio < 0.36) pushRhythm(`high prose repetitiveness (DEFLATE ratio=${ratio.toFixed(2)} < 0.36)`)
  }

  return findings
}

export function checkProseText(rel, text, opts = {}) {
  const normRel = String(rel).replaceAll("\\", "/")
  const lines = text.replaceAll("\r\n", "\n").split("\n")
  const protectTerms = opts.protectTerms ?? []
  const isChangelog = CHANGELOG_FILE_RE.test(normRel) || /^changelog/i.test(basename(normRel))
  const findings = []
  const fileAllows = new Set()
  for (let i = 0; i < Math.min(lines.length, 10); i++) {
    if (/stop-ai-slop-ignore-file/i.test(lines[i] ?? "")) {
      const toks = parseAllow(lines[i])
      if (toks) for (const t of toks) fileAllows.add(t)
    }
  }

  const push = (rule, lineIdx, reason) => {
    if (isAllowedLine(lines, lineIdx, rule, fileAllows)) return
    findings.push({ rel: normRel, rule, severity: "warning", lineNo: lineIdx + 1, lines: [lines[lineIdx] ?? ""], reason })
  }

  let inFence = false
  let fenceChar = ""
  let inFrontmatter = lines[0]?.trim() === "---"
  const proseBodyLines = []
  let boldRun = []

  const flushBoldRun = () => {
    if (boldRun.length >= 4) {
      const hasInlineCode = boldRun.some((b) => /`[^`]+`/.test(b.raw))
      const hypeCount = boldRun.reduce((acc, b) => acc + (b.masked.match(HYPE_WORDS_RE)?.length ?? 0), 0)
      if (!hasInlineCode && hypeCount >= 2) {
        push("prose/ai-rhetoric", boldRun[0].idx, `${boldRun.length} consecutive AI hype bold-leadin bullets`)
      }
    }
    boldRun = []
  }

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? ""
    const trimmed = raw.trim()
    if (inFrontmatter) {
      if (i > 0 && trimmed === "---") inFrontmatter = false
      continue
    }
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed)
    if (fenceMatch !== null) {
      flushBoldRun()
      if (!inFence) {
        inFence = true
        fenceChar = fenceMatch[1][0]
      } else if (fenceMatch[1][0] === fenceChar) {
        inFence = false
        fenceChar = ""
      }
      continue
    }
    if (inFence) continue

    const masked = maskProseLine(raw, protectTerms)
    if (!trimmed.startsWith("#") && !trimmed.startsWith("|")) {
      proseBodyLines.push(masked)
    }

    if (/^\s*[-*]\s+\*\*[^*]+\*\*\s*[:—-]/.test(raw)) {
      boldRun.push({ idx: i, raw, masked })
    } else {
      flushBoldRun()
    }

    if (!isChangelog && DIFF_ANCHORED_RE.test(masked)) {
      const m = DIFF_ANCHORED_RE.exec(masked)
      push("prose/diff-anchored-doc", i, m ? m[0] : "diff-anchored narration")
    }

    let rhetoricHit = false
    for (const pat of EN_RHETORIC_PATTERNS) {
      const m = pat.re.exec(masked)
      if (m !== null) {
        push("prose/ai-rhetoric", i, `${pat.tag}: ${m[0].trim().slice(0, 60)}`)
        rhetoricHit = true
        break
      }
    }
    if (!rhetoricHit) {
      for (const pat of RU_RHETORIC_PATTERNS) {
        const m = pat.re.exec(masked)
        if (m !== null) {
          push("prose/ai-rhetoric", i, `${pat.tag}: ${m[0].trim().slice(0, 60)}`)
          break
        }
      }
    }

    if (opts.prBody || opts.commitMsg) {
      if (PR_TEMPLATE_RE.test(raw)) {
        push("prose/pr-slop", i, "unfilled PR template placeholder")
      } else if (PR_FILLER_RE.test(masked)) {
        const m = PR_FILLER_RE.exec(masked)
        push("prose/pr-slop", i, `generic PR filler: ${m[0]}`)
      }
    }
  }
  flushBoldRun()

  if ((opts.prBody || opts.commitMsg) && PR_UNVERIFIED_PASS_RE.test(text) && !PR_CMD_EVIDENCE_RE.test(text)) {
    const idx = lines.findIndex((l) => PR_UNVERIFIED_PASS_RE.test(l))
    push("prose/pr-slop", Math.max(0, idx), "unverified 'All tests pass' claim without test command or output")
  }

  if (opts.rhythm === true && !isChangelog) {
    for (const rf of computeRhythmFindings(normRel, proseBodyLines)) {
      if (!fileAllows.has("*") && !fileAllows.has(rf.rule)) findings.push(rf)
    }
  }

  return findings
}

export function checkProse(paths, root, opts = {}) {
  const excludePaths = opts.excludePaths ?? []
  const genCtx = opts.genCtx ?? null
  const changedFiles = opts.changedFiles instanceof Set ? opts.changedFiles : null
  const files = collectProseFiles(paths, root, excludePaths)
  const findings = []
  for (const file of files) {
    const rel = toRel(root, file)
    if (changedFiles !== null && !changedFiles.has(rel)) continue
    const text = readScannable(file)
    if (text === null) continue
    if (isGeneratedFile(rel, text, genCtx)) continue
    findings.push(...checkProseText(rel, text, opts))
  }
  return findings
}
