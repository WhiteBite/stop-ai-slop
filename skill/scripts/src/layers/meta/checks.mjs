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

function maskMetaLine(line) {
  return line
    .replace(/`[^`]*`/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/«[^»]{1,120}»/g, " ")
    .replace(/"[^"\n]{1,120}"/g, " ")
    .replace(/\[[^\]\n]{0,120}\]/g, " ")
}

function wordCountOf(masked) {
  return (masked.match(/[\p{L}\p{N}]+/gu) ?? []).length
}

export function checkMetaArtifactText(rel, text, opts = {}) {
  const normRel = String(rel).replaceAll("\\", "/")
  const kind = metaArtifactKind(normRel) ?? opts.kind ?? "changelog"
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
  let aiHits = 0
  let aiHitLines = 0
  let firstAiLine = -1

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? ""
    const trimmed = raw.trim()
    const step = markdownBodyStep(bodyState, i, trimmed)
    if (step !== "body") continue
    if (kind === "commit" && ((scissorsIndex !== -1 && i >= scissorsIndex) || trimmed.startsWith("#"))) continue
    const masked = maskMetaLine(raw)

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
    } else if (kind === "changelog" && EMPTY_ENTRY_RE.test(trimmed)) {
      push("meta/generic-entry", i, "empty changelog entry (N/A, TBD, bare bullet)")
    }

    if ((kind === "commit" || kind === "pr") && PLACEHOLDER_RE.test(trimmed)) {
      const m = PLACEHOLDER_RE.exec(trimmed)
      push("meta/template-placeholder", i, `unfilled template placeholder: ${m[0].trim().slice(0, 60)}`)
    }

    if (kind === "commit") {
      const m = EMOJI_BULLET_PREFIX_RE.exec(raw)
      const rest = raw.slice(m[0].length)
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
