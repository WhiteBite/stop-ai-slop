import { CLI_SKIPPED_SEGMENTS } from "../../profiles.mjs"
import { collectMatchingFiles, toRel } from "../../runtime/paths.mjs"
import { readScannable } from "../../runtime/diskio.mjs"
import { isGeneratedFile } from "../../generated.mjs"
import { pathMatches } from "../../runtime/config.mjs"
import { isAllowedLine, parseAllowTokens } from "../shared/allow.mjs"
import { createMarkdownBodyState, markdownBodyStep } from "../shared/markdown-body.mjs"
import { EMOJI } from "../../markers.mjs"

// Agent-written prose artifacts; routing is deliberately narrow — arbitrary markdown stays with the prose layer.
const COMMIT_FILE_RE = /(?:^|\/)(?:\.gitmessage|commit[._-]?template|\.git-commit-(?:template|message))(?:\.[a-z0-9]+)*$/i
const PR_TEMPLATE_BASE_RE = /(?:^|\/)pull_request_template\.(?:md|markdown)$/i
const PR_TEMPLATE_DIR_RE = /(?:^|\/)\.github\/(?:PULL_REQUEST_TEMPLATE|pull_request_template)\/(?:[^/]+\.(?:md|markdown))$/i
const GITLAB_MR_RE = /(?:^|\/)\.gitlab\/merge_request_templates\/[^/]+\.(?:md|markdown)$/i
const CHANGELOG_BASE_RE = /^(?:changelog|history|releases)(?:[._ -][^/]*)?\.(?:md|markdown|txt)$/i

export function metaArtifactKind(rel) {
  const r = String(rel).replaceAll("\\", "/")
  const base = r.split("/").pop()
  if (COMMIT_FILE_RE.test(r)) return "commit"
  if (PR_TEMPLATE_BASE_RE.test(r) || PR_TEMPLATE_DIR_RE.test(r) || GITLAB_MR_RE.test(r)) return "pr"
  if (CHANGELOG_BASE_RE.test(base)) return "changelog"
  return null
}

export function isMetaArtifactPath(rel, extraPatterns = []) {
  if (metaArtifactKind(rel) !== null) return true
  return extraPatterns.some((p) => typeof p === "string" && p !== "" && pathMatches(rel, p))
}

export const ALLOW_META_RE = /(?:slop-allow\s*:\s*([^->*\n]+)|stop-ai-slop-ignore-(?:line|next-line|file)(?:\s+([a-z0-9_/, -]+))?)/i

const COMMIT_OPENER_RE =
  /^\s*(?:[-*+•]\s*)?(?:this\s+(?:commit|change|pr|pull\s+request)\s+(?:now\s+)?(?:adds?|added|implements?|implemented|introduces?|introduced|fixes?|fixed|updates?|updated|refactors?|refactored|improves?|improved|includes?|included|removes?|removed|changes?|changed|delivers?|overhauls?|reworks?|ships?|bumps?|drops?)|this\s+(?:commit|change|pr)\s*[:—-]|этот\s+коммит\s+(?:добавляет|исправляет|вводит|обновляет|рефакторит|меняет)|данный\s+коммит\s+(?:добавляет|исправляет|вводит|обновляет))(?![\p{L}\p{N}])/iu

const GENERIC_ADJ_RE =
  /(?<![\p{L}\p{N}])(?:various|misc(?:ellaneous)?|assorted|sundry)\s+(?:improvements?|enhancements?|bug\s+fixes|fixes|updates?|changes?|tweaks?|polish|adjustments?)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])bug\s+fixes\s+and\s+(?:enhancements?|improvements?)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:различн[\p{L}\p{N}]*|мелк[\p{L}\p{N}]*|разны[\p{L}\p{N}]*|прочи[\p{L}\p{N}]*|иные)\s+(?:улучшени[\p{L}\p{N}]*|исправлени[\p{L}\p{N}]*|изменени[\p{L}\p{N}]*|доработк[\p{L}\p{N}]*|фиксы)(?![\p{L}\p{N}])/iu
const GENERIC_SHORT_RE =
  /(?<![\p{L}\p{N}])(?:fixes|improvements?|updates?)\s+and\s+(?:enhancements?|improvements?|misc\w+\s+\w+)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:исправлени[\p{L}\p{N}]*|улучшени[\p{L}\p{N}]*|доработк[\p{L}\p{N}]*)\s+и\s+(?:улучшени[\p{L}\p{N}]*|доработк[\p{L}\p{N}]*|исправлени[\p{L}\p{N}]*)(?![\p{L}\p{N}])/iu
const EMPTY_ENTRY_RE = /^\s*(?:[-*+•]\s*)?(?:\[\s*\]\s*)?(?:n\/?a|tbd|todo:?|none|no\s+changes|placeholder|lorem\s+ipsum|[-–—]+)\s*$/i

const PLACEHOLDER_RE =
  /\[(?:describe|add|insert|write|explain|list|summary|todo|tbd|your|the|brief|details?|changes?|steps?|checklist)[^\]\n]{0,100}\]|^\s*(?:[-*+•]\s*)?(?:tbd|todo(?::\s*fill[^\n]*)?|fill\s+in|placeholder)\s*$/i
const PLACEHOLDER_WORDS_MAX = 12

const EMOJI_BULLET_PREFIX_RE = /^\s*(?:[-*+•]\s*)?/

const META_AI_TERMS_RE =
  /\b(?:seamless(?:ly)?|robust|comprehensive|leverage[sd]?|leveraging|delve[sd]?|delving|furthermore|moreover|pivotal|tapestry|testament|meticulous(?:ly)?|boasts?|bolstered|vibrant|showcasing|fostering|intricate(?:ly)?|interplay|enduring|garner\w*|game-?changer|cutting-?edge|streamline[sd]?|elevate[sd]?|empower\w*|effortless(?:ly)?|it'?s worth noting|in today'?s fast-paced)\b/gi
const AI_SIG_MIN_HITS = 3
const AI_SIG_MIN_LINES = 2
const AI_SIG_SINGLE_LINE_HITS = 5

// Narrow first-person reasoning narration; RU verbs carry a right boundary so reflexive «проверюсь» stays out.
const COT_LEAK_RE =
  /(?:\blet\s+me\s+(?:think|analyze|analyse|break\s+(?:this|it)\s+down|figure\s+(?:this|it)\s+out|work\s+through|walk\s+through|reason\s+through)\b|\blet'?s\s+(?:think\s+through|break\s+(?:this|it)\s+down|reason\s+through|analyze)\b|^wait,\s|\b(?:thinking|reasoning)\s+through\s+(?:this|the)\b|^(?:first|now|next|then),?\s+i(?:'ll|'m\s+going\s+to|\s+will)\s+(?:analyze|analyse|examine|inspect|look\s+at|investigate|check|verify)\b|давайте\s+(?:подумаем|разбер[её]мся|проанализируем)(?![\p{L}\p{N}])|^(?:сначала|теперь)\s+я\s+(?:проанализирую|разберу|изучу|посмотрю|проверю)(?![\p{L}\p{N}]))/imu

// Test-claims: template status lines retelling CI's job; checked boxes need 2+ (a single one is a filled template).
// Plural «tests» only (singular «test:» is a commit-type prefix); the status word must close the payload.
const TEST_CLAIM_TAIL = "(?:\\s*[.!,]|\\s*[✓✅🎉]|\\s*[([]\\d[\\d\\s/,]*(?:(?:passed|failed|skipped)[\\d\\s/,]*)*[)\\]])*\\s*$"
const TEST_CLAIM_LINE_RE = new RegExp(
  "^\\s*[-*+•]?\\s*(?:(?:✅|✔️|☑️|✓)\\s*(?:all\\s+)?(?:the\\s+)?tests\\s+(?:are\\s+)?(?:now\\s+)?(?:pass|passes|passing|green)|(?:all\\s+)?tests\\s*:\\s*(?:all\\s+)?(?:passing|pass|green|✓|✅)|(?:✅|✔️|☑️)\\s*(?:все\\s+)?тесты\\s+(?:проходят|пройдены|зел[её]ные)|тесты\\s*:\\s*(?:все\\s+)?(?:проходят|пройдены|зел[её]ные))" +
    TEST_CLAIM_TAIL,
  "iu",
)
// Ordered «tests … pass» shape; leading imperative verbs are work statements («make tests pass»), not status claims.
const TEST_CLAIM_EMOJI_RE = new RegExp(
  "^(?!.*\\b(?:make|making|ensure|ensuring|fix|fixing|get|getting|keep|keeping|help|helping|force|forcing|allow|allowing|let)(?:\\s+(?:sure|that))*\\s+(?:(?:all|the|our|these|those)\\s+)*tests\\b)(?=.*(?:✅|✔️|☑️|✓))(?=.*\\btests\\b\\s*[:—–-]?\\s*(?:[✅✔️☑️✓]\\s*)?(?:all\\s+|now\\s+|still\\s+)*\\d*(?:\\s*\\/\\s*\\d+)?\\s*(?:are\\s+)?pass(?:ed|es|ing)?" +
    TEST_CLAIM_TAIL +
    ").{1,200}$",
  "iu",
)
const TEST_CLAIM_BULLET_RE = new RegExp(
  "^\\s*[-*+•]\\s*(?:all\\s+)?(?:the\\s+)?\\d*(?:\\s*\\/\\s*\\d+)?\\s*tests\\s+(?:now\\s+)?(?:all\\s+)?pass(?:ed|es|ing)?" + TEST_CLAIM_TAIL,
  "iu",
)
// A runner/command mention anywhere in the line is evidence — the exemption is order-independent.
const TEST_EVIDENCE_RE =
  /(?:\bpytest\b|\bjest\b|\bvitest\b|\bmocha\b|\bava\b|\bnosetests?\b|\btox\b|\bphpunit\b|\brspec\b|\bminitest\b|\bctest\b|\bcargo\s+test\b|\bgo\s+test\b|\bnpm\s+test\b|\byarn\s+test\b|\bpnpm\s+test\b|\bmake\s+test\b|\bgradle\w*\s+test\b|\bmvn\s+test\b|\bunittest\b|\bctest\b|--[\w-]+|\.\/[\w./-]+|\bbin\/[\w./-]+)/i
const CHECKED_GENERIC_BOX_RE =
  /^\s*[-*+•]\s*\[[xх✓✔]\]\s*(?:(?:all\s+)?(?:unit\s+|integration\s+|e2e\s+)?tests\s+(?:pass|passes|passing|green)|lint(?:ing)?\s+(?:passes?|passing|clean|green)|(?:все\s+)?тесты\s+(?:проходят|пройдены|зел[её]ные)|линт\s+(?:проходит|чист))\s*[.。]?\s*$/iu
const CHECKED_BOX_MIN = 2

// Files-changed retelling: bullets opening with a file path, a separator and a description.
const FILE_RETELL_LINE_RE =
  /^\s*[-+•*]\s*`?(?:[\w@.-]+\/)+[\w@.,+-]*\.[a-z0-9]{1,6}`?\s*(?:\s[([][^)\n]{0,60}[)\]])?\s*[:—–-]\s*\S/i
// GNU ChangeLog entries are tab-indented in practice; markdown asterisk bullets stay in scope.
const GNU_CHANGELOG_LINE_RE =
  /^\t+\*\s*`?(?:[\w@.-]+\/)+[\w@.,+-]*\.[a-z0-9]{1,6}`?\s*(?:\s[([][^)\n]{0,60}[)\]])?\s*[:—–-]\s*\S/i
// Compiler diagnostics keyed by file and line number are evidence, not a diff retelling.
const FILE_DIAGNOSTIC_RE = /^\s*[-+•*]\s*`?(?:[\w@.-]+\/)+[\w@.,+-]*\.[a-z0-9]{1,6}:\d/i
// Migration/upgrade sections carry per-file user instructions; the section lasts until the next opener-shaped line.
const MIGRATION_HEADING_RE = /^\s*(?:#{1,6}\s+[^\n]*(?:migrat|upgrad|breaking|porting)[^\n]*|(?:migration|upgrade|breaking\s+changes?|porting)[^\n:]{0,40}:)\s*$/i
const SECTION_OPENER_RE = /^\s*(?:#{1,6}\s+\S[^\n]*|[A-ZА-Я][^\n:]{0,60}:)\s*$/
const FILE_RETELL_MIN = 3

function escapedAt(text, pos) {
  let slashes = 0
  for (let i = pos - 1; i >= 0 && text[i] === "\\"; i--) slashes += 1
  return slashes % 2 === 1
}

// Quote spans cross blank lines only via continuation-opening; unclosed openers degrade to inert, masking nothing.
function scanStraightQuotes(lines, ignoreLine = null, inertQuotes = new Set()) {
  const bodyState = createMarkdownBodyState(lines)
  let inQuote = false
  let inlineCodeLen = 0
  let openerKey = null
  let blankSeen = false
  const unclosed = []
  const infos = lines.map((line, index) => {
    const info = { body: false, blockquote: false, startInQuote: inQuote, endInQuote: inQuote, quotes: [] }
    if (ignoreLine !== null && ignoreLine(line, index)) return info
    const step = markdownBodyStep(bodyState, index, (line ?? "").trim())
    info.body = step === "body"
    if (!info.body) return info
    if ((line ?? "").trim() === "") {
      if (inQuote) blankSeen = true
      return info
    }
    if (/^\s*>/.test(line)) {
      info.blockquote = true
      return info
    }
    let continuationPos = -1
    if (inQuote && blankSeen) {
      const firstIdx = line.search(/\S/)
      if (line[firstIdx] === '"' && inlineCodeLen === 0 && !escapedAt(line, firstIdx) && !inertQuotes.has(`${index}:${firstIdx}`)) {
        continuationPos = firstIdx
      } else {
        if (openerKey !== null) unclosed.push(openerKey)
        openerKey = null
        inQuote = false
        info.startInQuote = false
      }
      blankSeen = false
    }
    for (let pos = 0; pos < line.length; pos++) {
      const ch = line[pos]
      if (ch === "`" && !escapedAt(line, pos)) {
        let runEnd = pos + 1
        while (runEnd < line.length && line[runEnd] === "`") runEnd += 1
        const runLen = runEnd - pos
        if (inlineCodeLen === 0) inlineCodeLen = runLen
        else if (runLen === inlineCodeLen) inlineCodeLen = 0
        pos = runEnd - 1
        continue
      }
      if (ch !== '"' || inlineCodeLen !== 0 || escapedAt(line, pos) || pos === continuationPos || inertQuotes.has(`${index}:${pos}`)) continue
      if (!inQuote && /\d/.test(line[pos - 1] ?? "")) continue
      info.quotes.push(pos)
      inQuote = !inQuote
      openerKey = inQuote ? `${index}:${pos}` : null
    }
    info.endInQuote = inQuote
    return info
  })
  if (inQuote && openerKey !== null) unclosed.push(openerKey)
  return { infos, unclosed }
}

// Iterating to a fixpoint: neutralizing one opener shifts parity and can expose the next unclosed one.
function scanQuotesDegraded(lines, ignoreLine = null) {
  const inert = new Set()
  let result = scanStraightQuotes(lines, ignoreLine, inert)
  for (let attempt = 0; attempt < 8; attempt++) {
    const fresh = result.unclosed.filter((key) => !inert.has(key))
    if (fresh.length === 0) break
    for (const key of fresh) inert.add(key)
    result = scanStraightQuotes(lines, ignoreLine, inert)
  }
  return result.infos
}

// Straight-quote spans are range-masked so author voice before or after a quotation on the same line remains visible.
export function quotationMask(lines) {
  return scanQuotesDegraded(lines).map((info) => info.blockquote || (info.startInQuote && info.quotes.length === 0))
}

// HTML comments (incl. multi-line) blanked length-preservingly: positions stay aligned with the raw line.
function blankHtmlComments(lines) {
  let inComment = false
  return lines.map((line) => {
    let out = ""
    let i = 0
    while (i < line.length) {
      if (inComment) {
        const end = line.indexOf("-->", i)
        if (end === -1) {
          out += " ".repeat(line.length - i)
          i = line.length
        } else {
          out += " ".repeat(end + 3 - i)
          inComment = false
          i = end + 3
        }
      } else if (line.startsWith("<!--", i)) {
        const end = line.indexOf("-->", i + 4)
        if (end === -1) {
          out += " ".repeat(line.length - i)
          inComment = true
          i = line.length
        } else {
          out += " ".repeat(end + 3 - i)
          i = end + 3
        }
      } else {
        out += line[i]
        i += 1
      }
    }
    return out
  })
}

function blankStraightQuoteRanges(line, info) {
  if (!info.body) return line
  if (info.blockquote) return " "
  if (!info.startInQuote && info.quotes.length === 0) return line
  const ranges = []
  let openAt = info.startInQuote ? 0 : -1
  for (const pos of info.quotes) {
    if (openAt === -1) openAt = pos
    else {
      ranges.push([openAt, pos + 1])
      openAt = -1
    }
  }
  if (openAt !== -1) ranges.push([openAt, line.length])
  let out = ""
  let cursor = 0
  for (const [rangeStart, rangeEnd] of ranges) {
    out += line.slice(cursor, rangeStart) + " "
    cursor = rangeEnd
  }
  return out + line.slice(cursor)
}

function maskMetaLine(line, quoteInfo) {
  return blankStraightQuoteRanges(line, quoteInfo)
    .replace(/`[^`]*`/g, " ")
    .replace(/\[[^\]\n]{0,120}\]\([^)\n]*\)|\[[^\]\n]{0,120}\]\[[^\]\n]*\]/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/«[^»]{1,120}»/g, " ")
    .replace(/“[^”\n]{1,120}”/g, " ")
    .replace(/\[\^[^\]\n]{1,40}\]/g, " ")
}

function wordCountOf(masked) {
  return (masked.match(/[\p{L}\p{N}]+/gu) ?? []).length
}

export function checkMetaArtifactText(rel, text, opts = {}) {
  const normRel = String(rel).replaceAll("\\", "/")
  const kind = opts.kind ?? metaArtifactKind(normRel) ?? "changelog"
  const extraPatterns = opts.metaArtifactPaths ?? []
  const lines = text.replaceAll("\r\n", "\n").split("\n")
  const findings = []
  const fileAllows = new Set()
  for (let i = 0; i < Math.min(lines.length, 10); i++) {
    if (/stop-ai-slop-ignore-file/i.test(lines[i] ?? "")) {
      const toks = parseAllowTokens(lines[i], ALLOW_META_RE)
      if (toks) for (const t of toks) fileAllows.add(t)
    }
  }
  const allow = (lineIdx, ruleId) => isAllowedLine(lines, lineIdx, ruleId, fileAllows, ALLOW_META_RE)
  const push = (rule, lineIdx, reason) => {
    if (!allow(lineIdx, rule)) {
      findings.push({ rel: normRel, rule, severity: "advisory", lineNo: lineIdx + 1, lines: [lines[lineIdx] ?? ""], reason })
    }
  }

  const bodyState = createMarkdownBodyState(lines)
  const scissorsIndex = kind === "commit" ? lines.findIndex((line) => /^\s*#\s*-{8,}\s*>8\s*-{8,}/.test(line)) : -1
  const htmlBlanked = blankHtmlComments(lines)
  const quoteInfo = scanQuotesDegraded(
    lines,
    (line, index) => kind === "commit" && ((scissorsIndex !== -1 && index >= scissorsIndex) || (line ?? "").trim().startsWith("#")),
  )
  let aiHits = 0
  let aiHitLines = 0
  let firstAiLine = -1
  let checkedBoxes = 0
  let firstCheckedBox = -1
  let emojiClaims = 0
  let firstEmojiClaim = -1
  let retellRunStart = -1
  let retellRunLen = 0
  let inMigrationSection = false
  const retellRuns = []

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? ""
    const trimmed = raw.trim()
    const step = markdownBodyStep(bodyState, i, trimmed)
    if (step !== "body") continue
    const htmlLine = htmlBlanked[i] ?? raw
    const masked = maskMetaLine(htmlLine, quoteInfo[i])
    const quoteMasked = blankStraightQuoteRanges(htmlLine, quoteInfo[i])
    if (SECTION_OPENER_RE.test(quoteMasked.trim())) {
      inMigrationSection = MIGRATION_HEADING_RE.test(quoteMasked.trim())
    }
    if (kind === "commit" && ((scissorsIndex !== -1 && i >= scissorsIndex) || trimmed.startsWith("#"))) continue

    if (COMMIT_OPENER_RE.test(masked)) {
      const m = COMMIT_OPENER_RE.exec(masked)
      push("meta/commit-opener", i, `agent-style opener: ${m[0].trim().slice(0, 60)}`)
    }

    if (GENERIC_ADJ_RE.test(masked)) {
      const m = GENERIC_ADJ_RE.exec(masked)
      push("meta/generic-entry", i, `generic filler entry: ${m[0].trim().slice(0, 60)}`)
    } else if (wordCountOf(masked) <= PLACEHOLDER_WORDS_MAX && GENERIC_SHORT_RE.test(masked)) {
      const m = GENERIC_SHORT_RE.exec(masked)
      push("meta/generic-entry", i, `generic filler entry: ${m[0].trim().slice(0, 60)}`)
    } else if (kind === "changelog" && EMPTY_ENTRY_RE.test(masked.trim())) {
      push("meta/generic-entry", i, "empty changelog entry (N/A, TBD, bare bullet)")
    }

    if ((kind === "commit" || kind === "pr") && PLACEHOLDER_RE.test(quoteMasked)) {
      const m = PLACEHOLDER_RE.exec(quoteMasked)
      push("meta/template-placeholder", i, `unfilled template placeholder: ${m[0].trim().slice(0, 60)}`)
    }

    if (kind === "commit") {
      const m = EMOJI_BULLET_PREFIX_RE.exec(quoteMasked)
      const rest = quoteMasked.slice(m[0].length)
      const first = [...rest.trimStart()][0] ?? ""
      if (first !== "" && EMOJI.test(first)) {
        push("meta/emoji-bullet", i, `emoji bullet marker: ${first}`)
      }
    }

    const lineHits = [...masked.matchAll(META_AI_TERMS_RE)]
    if (lineHits.length > 0) {
      aiHits += lineHits.length
      aiHitLines += 1
      if (firstAiLine === -1) firstAiLine = i
    }

    if ((kind === "commit" || kind === "pr") && COT_LEAK_RE.test(masked)) {
      const m = COT_LEAK_RE.exec(masked)
      push("meta/cot-leak", i, `chain-of-thought residue: ${m[0].trim().slice(0, 60)}`)
    }

    const claimSurface = kind === "commit" || kind === "pr"
    const hasEvidence = TEST_EVIDENCE_RE.test(raw)
    if (claimSurface && !hasEvidence && (TEST_CLAIM_LINE_RE.test(quoteMasked) || TEST_CLAIM_BULLET_RE.test(quoteMasked))) {
      push("meta/test-claims", i, `template test-status claim: ${trimmed.slice(0, 60)}`)
    } else if (claimSurface && !hasEvidence && CHECKED_GENERIC_BOX_RE.test(quoteMasked)) {
      checkedBoxes += 1
      if (firstCheckedBox === -1) firstCheckedBox = i
    } else if (claimSurface && !hasEvidence && TEST_CLAIM_EMOJI_RE.test(quoteMasked)) {
      emojiClaims += 1
      if (firstEmojiClaim === -1) firstEmojiClaim = i
    }

    const retellHit =
      claimSurface && !inMigrationSection && !GNU_CHANGELOG_LINE_RE.test(quoteMasked) && !FILE_DIAGNOSTIC_RE.test(quoteMasked) && FILE_RETELL_LINE_RE.test(quoteMasked)
    if (retellHit) {
      if (retellRunLen === 0) retellRunStart = i
      retellRunLen += 1
    } else if (trimmed !== "") {
      // blank lines are neutral (loose-list tolerance); any other content breaks the contiguous run.
      if (retellRunLen >= FILE_RETELL_MIN) retellRuns.push([retellRunStart, retellRunLen])
      retellRunLen = 0
    }
  }
  if (retellRunLen >= FILE_RETELL_MIN) retellRuns.push([retellRunStart, retellRunLen])

  if (checkedBoxes >= CHECKED_BOX_MIN) {
    push("meta/test-claims", firstCheckedBox, `${checkedBoxes} checked generic verification checkboxes`)
  }
  if (emojiClaims > 0) {
    push("meta/test-claims", firstEmojiClaim, `${emojiClaims} emoji-checkbox test-status line(s) retelling CI output`)
  }
  for (const [runStart, runLen] of retellRuns) {
    push("meta/files-changed-retelling", runStart, `${runLen} contiguous bullet lines retelling the diff file-by-file`)
  }

  if ((aiHits >= AI_SIG_MIN_HITS && aiHitLines >= AI_SIG_MIN_LINES) || aiHits >= AI_SIG_SINGLE_LINE_HITS) {
    push("meta/ai-signature", firstAiLine, `${aiHits} canonical AI terms across ${aiHitLines} lines`)
  }

  return findings
}

export function collectMetaArtifactFiles(paths, root, excludePaths = [], extraPatterns = []) {
  return collectMatchingFiles(paths, root, (rel) => isMetaArtifactPath(rel, extraPatterns), excludePaths, CLI_SKIPPED_SEGMENTS)
}

export function checkMetaArtifacts(paths, root, opts = {}) {
  const excludePaths = opts.excludePaths ?? []
  const genCtx = opts.genCtx ?? null
  const changedFiles = opts.changedFiles instanceof Set ? opts.changedFiles : null
  const extraPatterns = Array.isArray(opts.metaArtifactPaths) ? opts.metaArtifactPaths : []
  const files = collectMetaArtifactFiles(paths, root, excludePaths, extraPatterns)
  const findings = []
  for (const file of files) {
    const rel = toRel(root, file)
    if (changedFiles !== null && !changedFiles.has(rel)) continue
    const text = readScannable(file)
    if (text === null) continue
    if (isGeneratedFile(rel, text, genCtx)) continue
    findings.push(...checkMetaArtifactText(rel, text, { ...opts, metaArtifactPaths: extraPatterns }))
  }
  return findings
}
