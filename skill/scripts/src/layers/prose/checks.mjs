import { basename } from "node:path"
import { deflateRawSync } from "node:zlib"
import { CLI_SKIPPED_SEGMENTS } from "../../profiles.mjs"
import { collectMatchingFiles, toRel } from "../../runtime/paths.mjs"
import { readScannable } from "../../runtime/diskio.mjs"
import { isGeneratedFile } from "../../generated.mjs"
import { isAllowedLine, parseAllowTokens } from "../shared/allow.mjs"
import { createMarkdownBodyState, markdownBodyStep } from "../shared/markdown-body.mjs"
import { computeProseShapeFeatures, evaluateDocShape, evaluatePrShape } from "./shape.mjs"
import { normalizeTypography } from "../../markers.mjs"

export const PROSE_EXT_RE = /\.(?:md|mdx|txt|rst)$/i
export const CHANGELOG_FILE_RE = /(?:^|\/)(?:changelog|history|releases)(?:\.[a-z]+)?\.md$/i
export const DOC_SHAPE_FILE_RE = /\.(?:md|mdx)$/i
const DOC_SHAPE_TEMPLATE_RE = /(?:^|\/)\.github\/(?:(?:issue_template|pull_request_template)(?:[/.]))/i

export const ALLOW_PROSE_RE = /(?:slop-allow\s*:\s*([^->*\n]+)|stop-ai-slop-ignore-(?:line|next-line|file)(?:\s+([a-z0-9_/, -]+))?)/i

export const DIFF_ANCHORED_RE = /\b(?:was\s+refactored\s+to\s+replace|has\s+been\s+refactored\s+to\s+replace|previously\s+used\s+instead\s+of|no\s+longer\s+relies\s+on\s+the\s+old|replaced\s+the\s+legacy\s+implementation\s+with)\b|(?:ранее\s+использовал(?:ось|ась|ся|ись)\s+вместо|было\s+переработано\s+вместо|вместо\s+старой\s+реализации)/i

export const EN_RHETORIC_PATTERNS = [
  { tag: "binary-contrast", re: /\b(?:it'?s|this\s+is)\s+not\s+just\s+[^.!?\n]{3,60}\s*(?:—|--|–|,)\s*it'?s\s+/i },
  { tag: "not-only-but-also", re: /\bnot\s+only\s+does\s+it\s+[^.!?\n]{3,70},\s+(?:it\s+also|but\s+it\s+also)\b/i },
  { tag: "throat-clearing", re: /\b(?:it\s+is\s+worth\s+noting\s+that|in\s+today'?s\s+fast-paced\s+\w+|let'?s\s+(?:dive|delve)\s+into|let\s+us\s+(?:dive|delve)\s+into)\b/i },
  { tag: "fake-profound-closer", re: /\b(?:in\s+conclusion,\s+this\s+paves\s+the\s+way|only\s+time\s+will\s+tell|represents\s+a\s+paradigm\s+shift|stands\s+as\s+a\s+testament\s+to)\b/i },
  { tag: "unsourced-weasel", re: /\b(?:experts\s+agree\s+that|industry\s+leaders\s+(?:agree|note)\s+that|studies\s+have\s+shown\s+that)\b/i },
  { tag: "en-measured-strong:not-because-because", re: /\bnot\s+because\s+[^.!?\n]{2,60}[.…]\s*(?:but\s+)?because\b/i },
  { tag: "en-measured-strong:heres-what", re: /\bhere'?s\s+(?:what|why|the\s+thing)\b/i },
  { tag: "en-measured-strong:worth-mentioning", re: /\bworth\s+(?:noting|mentioning)\b/i, aggregateOnly: true },
  { tag: "en-measured-strong:feels-like", re: /\b(?:it|this|that)\s+feels\s+like\b/i, aggregateOnly: true },
  { tag: "en-measured-strong:real-reframe", re: /\bthe\s+real\s+(?:question|problem|challenge)\s+is\b/i },
  { tag: "en-measured-strong:genuinely", re: /\bgenuinely\b/i, aggregateOnly: true },
  { tag: "en-measured-strong:actual-emphatic", re: /\bthe\s+actual\s+(?:problem|issue|challenge|question|truth|cause|culprit|fix|solution|implementation)\b/i },
  { tag: "en-measured-strong:that-said", re: /(?:^|[.!?]\s+)that\s+said\s*,/i, aggregateOnly: true },
  { tag: "en-measured-strong:false-familiarity", re: /\bone\s+of\s+those\s+[\p{L}\p{N}-]+/iu },
  { tag: "en-measured-strong:not-merely", re: /\bnot\s+merely\s+[^.!?\n]{3,60},\s+but\b/i },
]

export const RU_RHETORIC_PATTERNS = [
  { tag: "ru-kancelyarit", re: /(?:стоит\s+отметить,\s+что\s+данн|в\s+рамках\s+реализации\s+данн|ключевым\s+аспектом\s+является|давайте\s+погрузимся\s+в|подводя\s+итоги,\s+можно\s+(?:отметить|сказать)|является\s+критически\s+важным\s+для|данный\s+(?:модуль|подход|метод|инструмент|механизм)\s+позволяет|широкий\s+спектр\s+возможностей)/i },
  { tag: "ru-triad-negation", re: /(?:это\s+не\s+просто\s+[^.!?\n]{3,60}\s*(?:—|--|–)\s*это\s+)/i },
  { tag: "ru-calque", re: /(?:адресу[а-яё]*\s+(?:проблем|вопрос|задач)|на\s+ежедневной\s+основе|(?:^|[\s(«"'])это\s+про\s+[а-яё]|(?:^|[\s(«"'])в\s+моменте(?:[^а-яёa-z]|$)|базирован[а-яё]*\s+на\s)/i },
  { tag: "ru-hollow", re: /(?:таким\s+образом,?\s+можно\s+сделать\s+вывод|знаменует\s+новую\s+эру|открывает\s+новые\s+возможности|в\s+современном\s+мире|играет\s+ключевую\s+роль|важно\s+(?:понимать|отметить)|как\s+мы\s+видим)/i },
  { tag: "ru-hollow:important-remember", re: /важно\s+помнить/i, aggregateOnly: true },
  { tag: "ru-unsourced-weasel", re: /(?:исследования\s+показывают|эксперты\s+считают|уч[её]ные\s+доказали)/i },
]

export const AGGREGATE_ONLY_RHETORIC_TAGS = [...EN_RHETORIC_PATTERNS, ...RU_RHETORIC_PATTERNS].filter((pat) => pat.aggregateOnly === true).map((pat) => pat.tag)

export const EN_DENSITY_PATTERNS = [
  { tag: "en-transition-stacking", re: /(?:^|\n\s*|[.!?]\s+)(?:moreover|furthermore|additionally)\s*,/gi, threshold: 3, per: 200 },
  { tag: "en-in-todays", re: /\bin\s+today'?s\b/gi, threshold: 3, per: 200 },
  { tag: "en-not-just-but", re: /\bnot\s+just\s+[^.!?\n]{3,60},\s+but\b/gi, threshold: 3, per: 200 },
]

export const RU_DENSITY_PATTERNS = [
  { tag: "ru-yavlyaetsya", re: /явля(?:ется|ются)/gi, threshold: 3, per: 200 },
  { tag: "ru-pozvolyaet", re: /позволя(?:ет|ют)/gi, threshold: 3, per: 200 },
  { tag: "ru-obespechivaet", re: /обеспечива(?:ет|ют)/gi, threshold: 3, per: 200 },
  { tag: "ru-sposobstvuet", re: /способству(?:ет|ют)/gi, threshold: 3, per: 200 },
  { tag: "ru-osushchestvlyaetsya", re: /осуществля(?:ется|ются)/gi, threshold: 3, per: 200 },
  { tag: "ru-dannyy", re: /(?<![а-яё])данн(?:ый|ого|ым|ом|ая|ой|ую|ое)(?![а-яё])/gi, threshold: 4, per: 200 },
  { tag: "ru-imeet-smysl", re: /име(?:ет|ют)\s+смысл/gi, threshold: 3, per: 200 },
]

export const RU_TYPOGRAPHY_QUOTE_SPAN_RE = /"[^"\n]{1,120}"/g
export const RU_TYPOGRAPHY_DASH_RE = /[а-яё]\s+-\s+(?=[а-яё])/g
export const RU_TYPOGRAPHY_DECIMAL_RE = /(?<![\w.])\d+\.\d+(?![\w.])/g
export const RU_TYPOGRAPHY_DECIMAL_UNIT_RE = /^\s*(?:%|(?:кило|мега|гига|тера)?байт[а-яё]*|мс|мм|см|м|км|г|кг|т|секунд[а-яё]*|минут[а-яё]*|час[а-яё]*|дн[еяй][а-яё]*|недел[а-яё]*|месяц[а-яё]*|год[а-яё]*|лет|раза?|процент[а-яё]*|тысяч[а-яё]*|миллион[а-яё]*|миллиард[а-яё]*)(?![а-яёa-z0-9_])/i
export const RU_TYPOGRAPHY_MIN_CYRILLIC_WORDS = 8
export const RU_TYPOGRAPHY_MIN_QUOTE_SPANS = 3
export const RU_TYPOGRAPHY_MIN_QUOTE_LINES = 2
export const RU_TYPOGRAPHY_MIN_DASHES = 3
export const RU_TYPOGRAPHY_MIN_DASH_LINES = 2
export const RU_TYPOGRAPHY_MIN_DECIMALS = 3
export const RU_TYPOGRAPHY_MIN_DECIMAL_LINES = 2

export const LEXICON_VALIDATED_AT = "2026-12-12"
export const EN_LEXICAL_VOCABULARY = [
  { tag: "en-lex:additionally", re: /\badditionally\b/gi, ratio: 52.6, ratioSource: "paech-forensics-median", lifecycle: "active", tier: "support", validatedAt: LEXICON_VALIDATED_AT },
  { tag: "en-lex:furthermore", re: /\bfurthermore\b/gi, ratio: 75.1, ratioSource: "paech-forensics-median", lifecycle: "active", tier: "support", validatedAt: LEXICON_VALIDATED_AT },
  { tag: "en-lex:moreover", re: /\bmoreover\b/gi, ratio: 79.8, ratioSource: "paech-forensics-median", lifecycle: "active", tier: "support", validatedAt: LEXICON_VALIDATED_AT },
  { tag: "en-lex:crucial", re: /\bcrucial(?:ly)?\b/gi, ratio: 66.7, ratioSource: "paech-forensics-median", lifecycle: "active", tier: "core", validatedAt: LEXICON_VALIDATED_AT },
  { tag: "en-lex:pivotal", re: /\bpivotal(?:ly)?\b/gi, ratio: 72.8, ratioSource: "paech-forensics-median", lifecycle: "active", tier: "core", validatedAt: LEXICON_VALIDATED_AT },
  { tag: "en-lex:vital", re: /\bvital(?:ly)?\b/gi, ratio: 41.3, ratioSource: "paech-forensics-median", lifecycle: "active", tier: "support", validatedAt: LEXICON_VALIDATED_AT },
  { tag: "en-lex:landscape", re: /\blandscapes?\b/gi, ratio: 44, ratioSource: "paech-forensics-median", lifecycle: "active", tier: "core", validatedAt: LEXICON_VALIDATED_AT },
  { tag: "en-lex:foster", re: /\bfoster(?:s|ed|ing)?\b/gi, ratio: 38.2, ratioSource: "paech-forensics-median", lifecycle: "active", tier: "core", validatedAt: LEXICON_VALIDATED_AT },
  { tag: "en-lex:underscore", re: /\bunderscor(?:e|es|ed|ing)\b/gi, ratio: 67.2, ratioSource: "paech-forensics-median", lifecycle: "active", tier: "core", validatedAt: LEXICON_VALIDATED_AT },
  { tag: "en-lex:highlight", re: /\bhighlight(?:s|ed|ing)?\b/gi, ratio: 48.8, ratioSource: "paech-forensics-median", lifecycle: "active", tier: "support", validatedAt: LEXICON_VALIDATED_AT },
  { tag: "en-lex:seamless", re: /\bseamless(?:ly)?\b/gi, ratio: 55, ratioSource: "paech-forensics-median", lifecycle: "active", tier: "core", validatedAt: LEXICON_VALIDATED_AT },
  { tag: "en-lex:robust", re: /\brobust(?:ly|ness)?\b/gi, ratio: 54.7, ratioSource: "paech-forensics-median", lifecycle: "active", tier: "core", validatedAt: LEXICON_VALIDATED_AT },
  { tag: "en-lex:comprehensive", re: /\bcomprehensive(?:ly|ness)?\b/gi, ratio: 37.5, ratioSource: "paech-forensics-median", lifecycle: "active", tier: "core", validatedAt: LEXICON_VALIDATED_AT },
  { tag: "en-lex:streamline", re: /\bstreamlin(?:e|es|ed|ing)\b/gi, ratio: 49.3, ratioSource: "paech-forensics-median", lifecycle: "active", tier: "core", validatedAt: LEXICON_VALIDATED_AT },
  { tag: "en-lex:elevate", re: /\belevat(?:e|es|ed|ing)\b/gi, ratio: 28.2, ratioSource: "paech-forensics-median", lifecycle: "active", tier: "support", validatedAt: LEXICON_VALIDATED_AT },
  { tag: "en-lex:empower", re: /\bempower(?:s|ed|ing)?\b/gi, ratio: 41.7, ratioSource: "paech-forensics-median", lifecycle: "active", tier: "support", validatedAt: LEXICON_VALIDATED_AT },
  { tag: "en-lex:leverage", re: /\bleverag(?:e|es|ed|ing)\b/gi, ratio: 36, ratioSource: "paech-forensics-median", lifecycle: "active", tier: "support", validatedAt: LEXICON_VALIDATED_AT },
  { tag: "en-lex:multifaceted", re: /\bmultifaceted\b/gi, ratio: 604.3, ratioSource: "paech-forensics-median", lifecycle: "active", tier: "core", validatedAt: LEXICON_VALIDATED_AT },
  { tag: "en-lex:paramount", re: /\bparamount\b/gi, ratio: 60.2, ratioSource: "paech-forensics-median", lifecycle: "active", tier: "support", validatedAt: LEXICON_VALIDATED_AT },
  { tag: "en-lex:profound", re: /\bprofound(?:ly)?\b/gi, ratio: 85.7, ratioSource: "paech-forensics-median", lifecycle: "active", tier: "support", validatedAt: LEXICON_VALIDATED_AT },
  { tag: "en-lex:enhance", re: /\benhanc(?:e|es|ed|ing)\b/gi, ratio: 47.1, ratioSource: "paech-forensics-median", lifecycle: "active", tier: "core", validatedAt: LEXICON_VALIDATED_AT },
  { tag: "en-lex:outcomes", re: /\boutcomes\b/gi, ratio: 71.4, ratioSource: "paech-forensics-median", lifecycle: "active", tier: "support", validatedAt: LEXICON_VALIDATED_AT },
  { tag: "en-lex:sustainable", re: /\bsustainabl(?:e|y)\b/gi, ratio: 47.5, ratioSource: "paech-forensics-median", lifecycle: "active", tier: "support", validatedAt: LEXICON_VALIDATED_AT },
  { tag: "en-lex:complexities", re: /\bcomplexit(?:y|ies)\b/gi, ratio: 28.9, ratioSource: "paech-forensics-median", lifecycle: "active", tier: "core", validatedAt: LEXICON_VALIDATED_AT },
  { tag: "en-lex:intricate", re: /\bintricate(?:ly)?\b/gi, ratio: 51.8, ratioSource: "paech-forensics-median", lifecycle: "active", tier: "core", validatedAt: LEXICON_VALIDATED_AT },
  { tag: "en-lex:nuanced", re: /\bnuanced?\b/gi, ratio: 144.4, ratioSource: "paech-forensics-median", lifecycle: "active", tier: "core", validatedAt: LEXICON_VALIDATED_AT },
  { tag: "en-lex:transformative", re: /\btransformative\b/gi, ratio: 116.8, ratioSource: "paech-forensics-median", lifecycle: "active", tier: "core", validatedAt: LEXICON_VALIDATED_AT },
  { tag: "en-lex:in-practice", re: /\bin\s+practice\b/gi, ratio: 12, ratioSource: "sloptells", lifecycle: "active", tier: "support", validatedAt: LEXICON_VALIDATED_AT },
  { tag: "en-lex:culinary", re: /\bculinary\b/gi, ratio: 17, ratioSource: "sloptells", lifecycle: "active", tier: "support", validatedAt: LEXICON_VALIDATED_AT },
  { tag: "en-lex:delve", re: /\bdelv(?:e|es|ed|ing)\b/gi, ratio: 103.7, ratioSource: "paech-forensics-median", lifecycle: "retired", tier: "archive", validatedAt: LEXICON_VALIDATED_AT },
  { tag: "en-lex:tapestry", re: /\btapestr(?:y|ies)\b/gi, ratio: 63.9, ratioSource: "paech-forensics-median", lifecycle: "retired", tier: "archive", validatedAt: LEXICON_VALIDATED_AT },
  { tag: "en-lex:testament", re: /\btestaments?\b/gi, ratio: 35.8, ratioSource: "paech-forensics-median", lifecycle: "retired", tier: "archive", validatedAt: LEXICON_VALIDATED_AT },
]
export const ACTIVE_EN_LEXICAL_VOCABULARY = EN_LEXICAL_VOCABULARY.filter((entry) => entry.lifecycle === "active")

export const LEXICAL_DENSITY_MIN_DISTINCT = 3
export const LEXICAL_DENSITY_THRESHOLD = 3
export const LEXICAL_DENSITY_PER = 200
export const DENSITY_MIN_WORDS = 30
export const DENSITY_MIN_COUNT = 3
export const AGGREGATE_SCORE_THRESHOLD = 1.5
export const AGGREGATE_UNIFORMITY_WEIGHT = 0.5
export const AGGREGATE_CV_MAX = 0.22
export const AGGREGATE_MATTR_MAX = 0.55
export const PROSE_RHYTHM_MIN_WORDS = 150
export const AGGREGATE_DENSITY_MAX_WEIGHT = 1.25

export const RU_NOUN_CHAIN_SUFFIX_RE = /(?:ни[еяюи]|ци[яюи]|ост[ьи]|инг[аеу]?)$/u
export const RU_NOUN_CHAIN_MIN_RUN = 4
export const WORD_TOKEN_RE = /[\p{L}\p{N}]+/gu

export const HYPE_WORDS_RE = /\b(?:seamless|seamlessly|robust|comprehensive|streamlined|elevate|empower|leverage|effortless|cutting-edge|game-changer)\b|(?:обеспечивает\s+максимальную|позволяет\s+эффективно|комплексный\s+подход|повышает\s+эффективность)/gi

// strict vale-ai-tells forms: advisory style lints, not provenance signals (TECH_DEBT P5)
export const ANNOUNCEMENT_HEADING_RE =
  /^#{1,6}\s+(?:what\s+(?:you'll|you\s+will|we'll|we\s+will)\s+(?:learn|cover|build)|what\s+to\s+expect|here's\s+what\s+you'll\s+get)\s*$/i
export const SHELL_NOUN_COPULA_RE =
  /(?:^|[.!?]\s+)(?:the\s+(?:problem|difference|catch|issue|challenge|key|trick|point|idea|trouble|thing)\s+(?:is|was)\s+that|one\s+(?:catch|issue|problem|thing)\s+is\s+that)\b/i
// sentence boundary required: mid-sentence «is not optional.» is normative spec prose
export const MIC_DROP_STRICT_RE = /(?:^|[.!?]\s+)not\s+(?:magic|optional|random|arbitrary|negotiable)\.\s*$/i

export const CHAT_ARTIFACT_PATTERNS = [
  { tag: "en-hope-helps", re: /\bi\s+hope\s+this\s+helps\b/i },
  { tag: "en-certainly", re: /\bcertainly!/i },
  { tag: "en-great-question", re: /\bgreat\s+question\b/i },
  { tag: "en-would-you-like", re: /\bwould\s+you\s+like\s+me\s+to\b/i },
  { tag: "en-as-ai-model", re: /\bas\s+an\s+ai\s+(?:language\s+model|assistant)\b/i },
  { tag: "en-let-me-know", re: /\blet\s+me\s+know\s+if\s+you\s+(?:need|have)\b/i },
  { tag: "en-sure-here", re: /\bsure[,!]?\s+here(?:\s+is|'s|\s+are)\b/i },
  { tag: "en-any-questions", re: /\bif\s+you\s+have\s+any\s+(?:further\s+)?questions\b/i },
  { tag: "ru-hope-helps", re: /надеюсь[,.]?\s+это\s+поможет/i },
  { tag: "ru-great-question", re: /отличный\s+вопрос/i },
  { tag: "ru-language-model", re: /как\s+языковая\s+модель/i },
  { tag: "ru-want-me", re: /хотите,\s*я\s/i },
  { tag: "ru-any-questions", re: /если\s+у\s+вас\s+(?:есть|возникнут|остались)\s+вопросы/i },
  { tag: "ru-here-variant", re: /(?:^|\s)вот\s+вариант(?:[^а-яёa-z]|$)/i },
]

export const AI_FINGERPRINT_PATTERNS = [
  { tag: "oaicite-citation", re: /oaicite/i },
  { tag: "dagger-source", re: /†source\b/ },
  { tag: "copy-wrapper", re: /^[\s>]*(?:chatgpt|gemini|copilot)\s+said\s*:/i },
]
export const AI_URL_RE = /https?:\/\/\S+/g
export const AI_UTM_RE = /utm_source=(?:chatgpt\.com|openai|claude|perplexity|copilot|gemini)/i
export const MD_IMAGE_RESIDUE_RE = /!\[[^\]\n]{0,80}\]\(\s*https?:\/\//
export const MD_LINK_RESIDUE_RE = /\[[^\]\n]{1,80}\]\(\s*https?:\/\//
export const PLAIN_RESIDUE_FILE_RE = /\.(?:txt|rst)$/i
export const RST_FILE_RE = /\.rst$/i

export const PR_TEMPLATE_RE = /\[(?:describe\s+changes|insert\s+summary|add\s+description)[^\]]*\]|^\s*(?:TBD|TODO:\s*fill\s+PR)\s*$/i
export const PR_FILLER_RE = /\b(?:this\s+pr\s+makes\s+various\s+improvements|updated\s+files\s+as\s+requested|various\s+bug\s+fixes\s+and\s+improvements|comprehensive\s+overhaul\s+of|this\s+change\s+improves\s+overall)\b|(?:внес[её]ны\s+различные\s+улучшения|обновлены\s+файлы\s+по\s+запросу|различные\s+исправления\s+и\s+улучшения|комплексн(?:ая|ое|ой)\s+переработка)/i
export const PR_UNVERIFIED_PASS_RE = /\b(?:all\s+)?tests?\s+pass(?:ed|ing)?(?:\s+locally)?\b|(?:все\s+тесты\s+проходят|проверка\s+(?:завершилась\s+успешно|проходит))/i
export const PR_CMD_EVIDENCE_RE = /```|`[^`]*(?:test|jest|vitest|pytest|cargo|npm|node|go\s+test|selftest)[^`]*`|\b(?:npm\s+test|pytest|cargo\s+test|go\s+test|vitest|jest|--self-test)\b/i

export function isProseFile(rel) {
  return PROSE_EXT_RE.test(String(rel).replaceAll("\\", "/"))
}

export function collectProseFiles(paths, root, excludePaths = []) {
  return collectMatchingFiles(paths, root, isProseFile, excludePaths, CLI_SKIPPED_SEGMENTS)
}

export function normalizeProseTypography(line) {
  return normalizeTypography(line)
}

// object-replacement char keeps masked spans non-word without bridging word adjacency across the mask
export const MASKED_SPAN_CHAR = "\uFFFC"

// html comments render zero-width: delete them; visible spans (code, urls, quotes) stay opaque placeholders
export function maskProseLine(line, protectTerms = []) {
  let out = normalizeProseTypography(line)
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/`[^`]*`/g, MASKED_SPAN_CHAR)
    .replace(/https?:\/\/\S+/g, MASKED_SPAN_CHAR)
    .replace(/«[^»]{1,120}»/g, MASKED_SPAN_CHAR)
    .replace(/"[^"\n]{1,120}"/g, MASKED_SPAN_CHAR)
  for (const term of protectTerms) {
    if (!term) continue
    out = out.split(normalizeProseTypography(term)).join(MASKED_SPAN_CHAR)
  }
  return out
}

function isSoftWrappableProseLine(masked) {
  const trimmed = masked.trim()
  return trimmed.replaceAll(MASKED_SPAN_CHAR, "").trim() !== "" && !/^(?:[-*+]\s+|\d+[.)]\s+|>)/.test(trimmed)
}

export function joinSoftWrappedProseEntries(entries) {
  const groups = []
  let current = null
  const flush = () => {
    if (current !== null) groups.push(current)
    current = null
  }
  for (const entry of entries) {
    const piece = entry.masked.trim()
    const contiguous = current !== null && entry.idx === current.endIdx + 1
    if (!isSoftWrappableProseLine(entry.masked) || !contiguous) {
      flush()
      if (!isSoftWrappableProseLine(entry.masked)) continue
    }
    if (current === null) current = { idx: entry.idx, endIdx: entry.idx, masked: "", segments: [] }
    const start = current.masked.length === 0 ? 0 : current.masked.length + 1
    current.masked += `${start === 0 ? "" : " "}${piece}`
    current.segments.push({ idx: entry.idx, start, end: start + piece.length })
    current.endIdx = entry.idx
  }
  flush()
  return groups
}

function computeSoftWrappedHits(entries, directHitLines, patterns) {
  const hits = []
  for (const entry of joinSoftWrappedProseEntries(entries)) {
    for (const pat of patterns) {
      if (pat.aggregateOnly === true) continue
      const re = new RegExp(pat.re.source, pat.re.flags.replaceAll("g", ""))
      const match = re.exec(entry.masked)
      if (match === null) continue
      // the sentence-boundary prefix belongs to the preceding sentence: attribute at construct start
      const boundaryLead = /^[.!?]\s+/.exec(match[0])
      const start = match.index + (boundaryLead === null ? 0 : boundaryLead[0].length)
      const end = match.index + match[0].length
      const involved = entry.segments.filter((segment) => start < segment.end && end > segment.start)
      if (involved.length < 2 || involved.some((segment) => directHitLines.has(segment.idx))) continue
      const first = entry.segments.find((segment) => start >= segment.start && start < segment.end) ?? involved[0]
      hits.push({ idx: first.idx, tag: pat.tag, match: match[0], rule: pat.rule })
      break
    }
  }
  return hits
}

const RHETORIC_WRAP_PATTERNS = [...EN_RHETORIC_PATTERNS, ...RU_RHETORIC_PATTERNS].map((pat) => ({ ...pat, rule: "prose/ai-rhetoric" }))
const STRICT_WRAP_PATTERNS = [
  { tag: "shell-noun-copula", re: SHELL_NOUN_COPULA_RE, rule: "prose/shell-noun-copula" },
  { tag: "mic-drop", re: MIC_DROP_STRICT_RE, rule: "prose/mic-drop" },
]

// underscore emphasis strips only paired delimiters at word boundaries: snake_case identifiers are not emphasis
const stripUnderscoreEmphasis = (text) => {
  let out = text
  let prev = null
  while (prev !== out) {
    prev = out
    out = out
      .replace(/(^|[\s(>])__([^_\s](?:[^_]*[^_\s])?)__(?=[\s).,;:!?'"]|$)/g, "$1$2")
      .replace(/(^|[\s(>])_([^_\s](?:[^_]*[^_\s])?)_(?=[\s).,;:!?'"]|$)/g, "$1$2")
  }
  return out
}

// list/quote markers and bold wrappers are markdown furniture, not prose shape
const strictFormText = (masked) =>
  stripUnderscoreEmphasis(
    masked
      .trim()
      .replace(/^(?:(?:[-*+]|\d+[.)])\s+|(?:>\s*)+)+/, "")
      .replace(/^\*\*([^*]*)\*\*\s*$/, "$1"),
  ).trim()

// heading semantics live in the masked+normalized text: closing ATX hashes and emphasis containers are furniture
const headingTestText = (masked) => stripUnderscoreEmphasis(masked.trim().replace(/\s+#+\s*$/, "").replace(/\*+/g, "")).trim()

function computeRhythmFindings(rel, proseLines) {
  const text = proseLines.join("\n").trim()
  const words = text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? []
  if (words.length < PROSE_RHYTHM_MIN_WORDS) return []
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

function chainRunLength(tokens, start) {
  let len = 0
  while (start + len < tokens.length && RU_NOUN_CHAIN_SUFFIX_RE.test(tokens[start + len].toLowerCase())) len++
  return len
}

function regexCount(re, text) {
  const flags = re.flags.includes("g") ? re.flags : `${re.flags}g`
  return (text.match(new RegExp(re.source, flags)) ?? []).length
}

function regexTest(re, text) {
  return new RegExp(re.source, re.flags.replaceAll("g", "")).test(text)
}

export function computeLexicalDensity(maskedLines) {
  const text = maskedLines.join("\n")
  const words = text.match(WORD_TOKEN_RE) ?? []
  const hitEntries = ACTIVE_EN_LEXICAL_VOCABULARY.filter((entry) => regexTest(entry.re, text))
  const distinct = hitEntries.length
  const wordCount = words.length
  const fired =
    wordCount >= DENSITY_MIN_WORDS &&
    distinct >= LEXICAL_DENSITY_MIN_DISTINCT &&
    distinct * LEXICAL_DENSITY_PER >= LEXICAL_DENSITY_THRESHOLD * wordCount
  return {
    fired,
    distinct,
    wordCount,
    density: wordCount === 0 ? 0 : (distinct * LEXICAL_DENSITY_PER) / wordCount,
    hits: hitEntries.map((entry) => entry.tag),
  }
}

function lexicalEntryByTag(tag) {
  return ACTIVE_EN_LEXICAL_VOCABULARY.find((entry) => entry.tag === tag)
}

function hasNounChain(line) {
  const tokens = line.match(WORD_TOKEN_RE) ?? []
  for (let t = 0; t < tokens.length; t++) {
    const len = chainRunLength(tokens, t)
    if (len >= RU_NOUN_CHAIN_MIN_RUN) return true
    if (len > 0) t += len - 1
  }
  return false
}

function densitySignalWeight(pat, count, wordCount) {
  if (count === 0 || wordCount === 0) return 0
  const rateIntensity = (count * pat.per) / (pat.threshold * wordCount)
  const countIntensity = count / DENSITY_MIN_COUNT
  return Math.min(AGGREGATE_DENSITY_MAX_WEIGHT, rateIntensity, countIntensity)
}

export function computeAggregateProseScoreFromEntries(entries) {
  const logicalEntries = joinSoftWrappedProseEntries(entries)
  const maskedLines = logicalEntries.map((entry) => entry.masked)
  const text = maskedLines.join("\n")
  const words = text.match(WORD_TOKEN_RE) ?? []
  const signalWeights = new Map()
  const addSignal = (tag, weight = 1) => {
    if (!signalWeights.has(tag)) signalWeights.set(tag, weight)
  }
  for (const pat of [...EN_RHETORIC_PATTERNS, ...RU_RHETORIC_PATTERNS]) {
    if (pat.tag === "en-measured-strong:worth-mentioning" && signalWeights.has("throat-clearing")) continue
    if (maskedLines.some((line) => regexTest(pat.re, line))) addSignal(pat.tag)
  }
  for (const pat of [...EN_DENSITY_PATTERNS, ...RU_DENSITY_PATTERNS]) {
    const count = regexCount(pat.re, text)
    const weight = densitySignalWeight(pat, count, words.length)
    if (weight > 0) addSignal(pat.tag, weight)
  }
  if (computeLexicalDensity(maskedLines).fired) addSignal("en-lexical-density")
  if (regexCount(HYPE_WORDS_RE, text) >= 2) addSignal("hype-density")
  if (maskedLines.some(hasNounChain)) addSignal("ru-noun-chain")

  const rankedWeights = [...signalWeights.values()].sort((a, b) => b - a)
  let constructScore = 0
  for (let i = 0; i < rankedWeights.length; i++) constructScore += rankedWeights[i] / Math.sqrt(i + 1)
  const signals = [...signalWeights.keys()]

  const uniformity = []
  const sentences = text
    .split(/[.!?]+(?:\s+|$)/)
    .map((s) => (s.match(WORD_TOKEN_RE) ?? []).length)
    .filter((n) => n >= 4)
  if (words.length >= PROSE_RHYTHM_MIN_WORDS && sentences.length >= 8) {
    const mean = sentences.reduce((a, b) => a + b, 0) / sentences.length
    const variance = sentences.reduce((a, b) => a + (b - mean) ** 2, 0) / sentences.length
    const cv = mean > 0 ? Math.sqrt(variance) / mean : 1
    if (cv < AGGREGATE_CV_MAX) uniformity.push("cv")
  }
  const lowerWords = words.map((w) => w.toLowerCase())
  const win = 50
  if (lowerWords.length >= win * 2) {
    let sumTtr = 0
    const windows = lowerWords.length - win + 1
    for (let i = 0; i < windows; i++) sumTtr += new Set(lowerWords.slice(i, i + win)).size / win
    if (sumTtr / windows < AGGREGATE_MATTR_MAX) uniformity.push("mattr")
  }

  return {
    score: constructScore + uniformity.length * AGGREGATE_UNIFORMITY_WEIGHT,
    constructScore,
    constructCount: signals.length,
    uniformityCount: uniformity.length,
    signals: [...signals],
    uniformity,
  }
}

export function computeAggregateProseScore(maskedLines) {
  return computeAggregateProseScoreFromEntries(maskedLines.map((masked, idx) => ({ idx, masked })))
}

const CYRILLIC_CHAR_RE = /[А-Яа-яЁё]/
const LATIN_CHAR_RE = /[A-Za-z]/
const LATIN_HOMOGLYPH_RE = /[AaBCcEeHhKkMmOoPpTXxYy]/
export const RU_TYPOGRAPHY_UNIT_TOKEN_RE = /^(?:[mмkкMМGГ]?[AА][hч]?|[mмkкMМGГ]?[PР][aа]|[mмkк]?[TТ]л|[mмkк]?[OО]м|[mмkк]?[HН]|[kк]?W[hч]|[kк]?[VВ][AА]|[kк]?[VВ][aа][rр])$/u
const CODEISH_QUOTE_CHAR_RE = /[\\/_=<>{}[\]]/

function maskTypographyProseLine(line) {
  return line
    .replace(/\x60[^\x60]*\x60/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
}

function countWordScripts(text) {
  let cyrillic = 0
  let latin = 0
  for (const token of text.match(WORD_TOKEN_RE) ?? []) {
    if (CYRILLIC_CHAR_RE.test(token)) cyrillic++
    if (LATIN_CHAR_RE.test(token)) latin++
  }
  return { cyrillic, latin }
}

function straightQuoteCandidates(masked) {
  const candidates = []
  for (const match of masked.matchAll(RU_TYPOGRAPHY_QUOTE_SPAN_RE)) {
    const inner = match[0].slice(1, -1)
    if (!CYRILLIC_CHAR_RE.test(inner) || CODEISH_QUOTE_CHAR_RE.test(inner)) continue
    const cyrillicWords = (inner.match(WORD_TOKEN_RE) ?? []).filter((token) => CYRILLIC_CHAR_RE.test(token)).length
    candidates.push({ multiword: cyrillicWords >= 2 })
  }
  return candidates
}

function computeRuNounChainHits(entries) {
  const hits = []
  for (const e of entries) {
    const tokens = e.masked.match(WORD_TOKEN_RE) ?? []
    let best = 0
    let bestStart = 0
    for (let t = 0; t < tokens.length; t++) {
      const len = chainRunLength(tokens, t)
      if (len > best) {
        best = len
        bestStart = t
      }
      if (len > 0) t += len - 1
    }
    if (best >= RU_NOUN_CHAIN_MIN_RUN) hits.push({ idx: e.idx, best, chain: tokens.slice(bestStart, bestStart + best).join(" ") })
  }
  return hits
}

function computeRuTypographyInput(entries, lines) {
  const typEntries = entries.map((entry) => ({ idx: entry.idx, masked: maskTypographyProseLine(lines[entry.idx] ?? "") }))
  const scripts = countWordScripts(typEntries.map((entry) => entry.masked).join("\n"))
  if (scripts.cyrillic < RU_TYPOGRAPHY_MIN_CYRILLIC_WORDS || scripts.cyrillic < scripts.latin) return null
  return { typEntries, scripts }
}

function computeRuStraightQuoteTypography(entries, lines) {
  const input = computeRuTypographyInput(entries, lines)
  if (input === null) return null
  const { typEntries } = input
  let count = 0
  let firstIdx = null
  let hasMultiword = false
  const quoteLines = new Set()
  for (const entry of typEntries) {
    const candidates = straightQuoteCandidates(entry.masked)
    if (candidates.length === 0) continue
    count += candidates.length
    quoteLines.add(entry.idx)
    if (firstIdx === null) firstIdx = entry.idx
    if (candidates.some((candidate) => candidate.multiword)) hasMultiword = true
  }
  if (count < RU_TYPOGRAPHY_MIN_QUOTE_SPANS || quoteLines.size < RU_TYPOGRAPHY_MIN_QUOTE_LINES || !hasMultiword) return null
  return { count, firstIdx, cyrillic: input.scripts.cyrillic, latin: input.scripts.latin }
}

function computeRuSpacedDashTypography(entries, lines) {
  const input = computeRuTypographyInput(entries, lines)
  if (input === null) return null
  let count = 0
  let firstIdx = null
  const dashLines = new Set()
  for (const entry of input.typEntries) {
    const lineCount = (entry.masked.match(RU_TYPOGRAPHY_DASH_RE) ?? []).length
    if (lineCount === 0) continue
    count += lineCount
    dashLines.add(entry.idx)
    if (firstIdx === null) firstIdx = entry.idx
  }
  if (count < RU_TYPOGRAPHY_MIN_DASHES || dashLines.size < RU_TYPOGRAPHY_MIN_DASH_LINES) return null
  return { count, firstIdx }
}

function computeRuDecimalTypography(entries, lines) {
  const input = computeRuTypographyInput(entries, lines)
  if (input === null) return null
  let count = 0
  let firstIdx = null
  const decimalLines = new Set()
  for (const entry of input.typEntries) {
    let lineCount = 0
    for (const match of entry.masked.matchAll(RU_TYPOGRAPHY_DECIMAL_RE)) {
      if (RU_TYPOGRAPHY_DECIMAL_UNIT_RE.test(entry.masked.slice(match.index + match[0].length))) lineCount++
    }
    if (lineCount === 0) continue
    count += lineCount
    decimalLines.add(entry.idx)
    if (firstIdx === null) firstIdx = entry.idx
  }
  if (count < RU_TYPOGRAPHY_MIN_DECIMALS || decimalLines.size < RU_TYPOGRAPHY_MIN_DECIMAL_LINES) return null
  return { count, firstIdx }
}

function computeRuLatinHomoglyphTypography(entries, lines) {
  if (computeRuTypographyInput(entries, lines) === null) return null
  let count = 0
  let firstIdx = null
  const examples = []
  const seen = new Set()
  for (const entry of entries) {
    for (const token of entry.masked.match(WORD_TOKEN_RE) ?? []) {
      if (!CYRILLIC_CHAR_RE.test(token) || !LATIN_HOMOGLYPH_RE.test(token) || RU_TYPOGRAPHY_UNIT_TOKEN_RE.test(token)) continue
      count++
      if (firstIdx === null) firstIdx = entry.idx
      if (!seen.has(token) && examples.length < 3) {
        seen.add(token)
        examples.push(token)
      }
    }
  }
  if (count === 0) return null
  return { count, firstIdx, examples }
}

export function computeDocumentFindings(rel, entries, lines, fileAllows) {
  const findings = []
  if (entries.length === 0) return findings
  const logicalEntries = joinSoftWrappedProseEntries(entries)
  const text = logicalEntries.map((e) => e.masked).join("\n")
  const words = text.match(WORD_TOKEN_RE) ?? []
  const pushDoc = (rule, idx, reason) => {
    if (isAllowedLine(lines, idx, rule, fileAllows, ALLOW_PROSE_RE)) return
    findings.push({ rel, rule, severity: "warning", lineNo: idx + 1, lines: [lines[idx] ?? ""], reason })
  }

  if (words.length >= DENSITY_MIN_WORDS) {
    for (const pat of [...EN_DENSITY_PATTERNS, ...RU_DENSITY_PATTERNS]) {
      const count = (text.match(pat.re) ?? []).length
      if (count < DENSITY_MIN_COUNT || count * pat.per < pat.threshold * words.length) continue
      const lineRe = new RegExp(pat.re.source, "i")
      const first = logicalEntries.find((e) => lineRe.test(e.masked))
      if (first) {
        pushDoc("prose/ai-density", first.idx, `${pat.tag}: ${count} occurrences in ${words.length} words (>= ${pat.threshold} per ${pat.per})`)
      }
    }
  }

  const lexical = computeLexicalDensity(entries.map((e) => e.masked))
  if (lexical.fired) {
    const first = entries.find((e) => lexical.hits.some((tag) => {
      const entry = lexicalEntryByTag(tag)
      return entry !== undefined && regexTest(entry.re, e.masked)
    }))
    if (first) {
      const terms = lexical.hits.map((tag) => tag.replace(/^en-lex:/, "")).slice(0, 8).join(",")
      pushDoc("prose/ai-density", first.idx, `en-lexical-density: ${lexical.distinct} distinct terms in ${lexical.wordCount} words (>= ${LEXICAL_DENSITY_THRESHOLD} per ${LEXICAL_DENSITY_PER}): ${terms}`)
    }
  }

  for (const hit of computeRuNounChainHits(entries)) {
    pushDoc("prose/noun-chain", hit.idx, `ru-noun-chain: ${hit.best} chained verbal nouns: ${hit.chain.slice(0, 80)}`)
  }

  const straightQuotes = computeRuStraightQuoteTypography(entries, lines)
  if (straightQuotes !== null) {
    pushDoc(
      "prose/ru-typography",
      straightQuotes.firstIdx,
      `ru-straight-quotes: ${straightQuotes.count} straight-quoted Cyrillic spans in Russian prose (>= ${RU_TYPOGRAPHY_MIN_QUOTE_SPANS} across ${RU_TYPOGRAPHY_MIN_QUOTE_LINES} lines); use «ёлочки»`,
    )
  }
  const spacedDashes = computeRuSpacedDashTypography(entries, lines)
  if (spacedDashes !== null) {
    pushDoc(
      "prose/ru-typography",
      spacedDashes.firstIdx,
      `ru-hyphen-dashes: ${spacedDashes.count} spaced hyphens used as dashes in Russian prose (>= ${RU_TYPOGRAPHY_MIN_DASHES} across ${RU_TYPOGRAPHY_MIN_DASH_LINES} lines); use «—»`,
    )
  }
  const decimals = computeRuDecimalTypography(entries, lines)
  if (decimals !== null) {
    pushDoc(
      "prose/ru-typography",
      decimals.firstIdx,
      `ru-decimal-points: ${decimals.count} decimal points before Cyrillic units in Russian prose (>= ${RU_TYPOGRAPHY_MIN_DECIMALS} across ${RU_TYPOGRAPHY_MIN_DECIMAL_LINES} lines); use decimal comma`,
    )
  }
  const homoglyphs = computeRuLatinHomoglyphTypography(entries, lines)
  if (homoglyphs !== null) {
    pushDoc(
      "prose/ru-typography",
      homoglyphs.firstIdx,
      `ru-latin-homoglyphs: ${homoglyphs.count} mixed Cyrillic/Latin tokens in Russian prose: ${homoglyphs.examples.join(",")}`,
    )
  }

  const aggregate = computeAggregateProseScoreFromEntries(entries)
  if (aggregate.constructCount >= 1 && aggregate.score >= AGGREGATE_SCORE_THRESHOLD) {
    const parts = [...aggregate.signals, ...aggregate.uniformity].join(",")
    pushDoc(
      "prose/ai-aggregate",
      entries[0].idx,
      `aggregate score ${aggregate.score.toFixed(2)} >= ${AGGREGATE_SCORE_THRESHOLD.toFixed(2)} (${aggregate.constructCount} constructs, ${aggregate.uniformityCount} uniformity): ${parts}`,
    )
  }
  return findings
}

export function collectMaskedProseEntries(lines, opts = {}) {
  const bodyState = createMarkdownBodyState(lines)
  const entries = []
  const scissorsIndex = opts.commitMsg ? lines.findIndex((line) => /^\s*#\s*-{8,}\s*>8\s*-{8,}/.test(line)) : -1
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? ""
    const trimmed = raw.trim()
    if (markdownBodyStep(bodyState, i, trimmed) !== "body") continue
    if (opts.commitMsg && !((scissorsIndex === -1 || i < scissorsIndex) && !trimmed.startsWith("#"))) continue
    if (!trimmed.startsWith("#") && !trimmed.startsWith("|")) entries.push({ idx: i, masked: maskProseLine(raw, opts.protectTerms ?? []) })
  }
  return entries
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
      const toks = parseAllowTokens(lines[i], ALLOW_PROSE_RE)
      if (toks) for (const t of toks) fileAllows.add(t)
    }
  }

  const push = (rule, lineIdx, reason, severity = "warning") => {
    if (isAllowedLine(lines, lineIdx, rule, fileAllows, ALLOW_PROSE_RE)) return
    findings.push({ rel: normRel, rule, severity, lineNo: lineIdx + 1, lines: [lines[lineIdx] ?? ""], reason })
  }
  const isPlainResidueFile = PLAIN_RESIDUE_FILE_RE.test(normRel)
  const isRstFile = RST_FILE_RE.test(normRel)

  const bodyState = createMarkdownBodyState(lines)
  const proseBodyLines = []
  const proseBodyEntries = []
  const proseEntryIndexes = new Set(collectMaskedProseEntries(lines, opts).map((entry) => entry.idx))
  const scissorsIndex = opts.commitMsg ? lines.findIndex((line) => /^\s*#\s*-{8,}\s*>8\s*-{8,}/.test(line)) : -1
  const isCommitArtifactLine = (idx) => !opts.commitMsg || ((scissorsIndex === -1 || idx < scissorsIndex) && !(lines[idx] ?? "").trim().startsWith("#"))
  let boldRun = []
  const directRhetoricHitLines = new Set()
  const directStrictHitLines = new Set()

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
    const bodyStep = markdownBodyStep(bodyState, i, trimmed)
    if (bodyStep === "fence") flushBoldRun()
    if (bodyStep !== "body") continue
    if (!isCommitArtifactLine(i)) {
      flushBoldRun()
      continue
    }

    const masked = maskProseLine(raw, protectTerms)
    if (proseEntryIndexes.has(i)) {
      proseBodyLines.push(masked)
      proseBodyEntries.push({ idx: i, masked })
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
      if (pat.aggregateOnly === true) continue
      const m = pat.re.exec(masked)
      if (m !== null) {
        push("prose/ai-rhetoric", i, `${pat.tag}: ${m[0].trim().slice(0, 60)}`)
        directRhetoricHitLines.add(i)
        rhetoricHit = true
        break
      }
    }
    if (!rhetoricHit) {
      for (const pat of RU_RHETORIC_PATTERNS) {
        if (pat.aggregateOnly === true) continue
        const m = pat.re.exec(masked)
        if (m !== null) {
          push("prose/ai-rhetoric", i, `${pat.tag}: ${m[0].trim().slice(0, 60)}`)
          directRhetoricHitLines.add(i)
          break
        }
      }
    }

    for (const pat of CHAT_ARTIFACT_PATTERNS) {
      const m = pat.re.exec(masked)
      if (m !== null) {
        push("prose/chat-artifact", i, `${pat.tag}: ${m[0].trim().slice(0, 60)}`, "error")
        break
      }
    }

    for (const pat of AI_FINGERPRINT_PATTERNS) {
      const m = pat.re.exec(masked)
      if (m !== null) {
        push("prose/ai-fingerprint", i, `${pat.tag}: ${m[0].trim().slice(0, 60)}`, "error")
        break
      }
    }
    if (ANNOUNCEMENT_HEADING_RE.test(headingTestText(masked))) {
      push("prose/announcement-headings", i, `announcement heading: ${trimmed.slice(0, 60)}`)
    }
    const strictText = strictFormText(masked)
    if (SHELL_NOUN_COPULA_RE.test(strictText)) {
      const m = SHELL_NOUN_COPULA_RE.exec(strictText)
      push("prose/shell-noun-copula", i, `shell noun + copula: ${m[0].trim().slice(0, 60)}`)
      directStrictHitLines.add(i)
    }
    if (MIC_DROP_STRICT_RE.test(strictText)) {
      push("prose/mic-drop", i, `bare verdict mic-drop: ${strictText.slice(0, 60)}`)
      directStrictHitLines.add(i)
    }
    for (const um of raw.matchAll(AI_URL_RE)) {
      const m = AI_UTM_RE.exec(um[0])
      if (m !== null) {
        push("prose/ai-fingerprint", i, `ai-referrer-url: ${m[0]}`, "error")
        break
      }
    }
    if (isPlainResidueFile) {
      if (MD_IMAGE_RESIDUE_RE.test(raw)) {
        push("prose/ai-fingerprint", i, "markdown image residue in plain-text file", "error")
      } else if (isRstFile && MD_LINK_RESIDUE_RE.test(raw)) {
        push("prose/ai-fingerprint", i, "markdown link residue in reStructuredText file", "error")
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

  for (const hit of computeSoftWrappedHits(proseBodyEntries, directRhetoricHitLines, RHETORIC_WRAP_PATTERNS)) {
    push("prose/ai-rhetoric", hit.idx, `${hit.tag}: ${hit.match.trim().slice(0, 60)}`)
  }

  // a sentence split across physical soft-wrap lines is one prose sentence
  for (const hit of computeSoftWrappedHits(proseBodyEntries, directStrictHitLines, STRICT_WRAP_PATTERNS)) {
    const prefix = hit.rule === "prose/mic-drop" ? "bare verdict mic-drop" : "shell noun + copula"
    push(hit.rule, hit.idx, `${prefix}: ${hit.match.trim().slice(0, 60)}`)
  }

  const artifactEntries = lines.map((line, idx) => ({ line, idx })).filter(({ idx }) => isCommitArtifactLine(idx))
  const artifactText = artifactEntries.map(({ line }) => line).join("\n")
  if ((opts.prBody || opts.commitMsg) && PR_UNVERIFIED_PASS_RE.test(artifactText) && !PR_CMD_EVIDENCE_RE.test(artifactText)) {
    const idx = artifactEntries.find(({ line }) => PR_UNVERIFIED_PASS_RE.test(line))?.idx ?? 0
    push("prose/pr-slop", Math.max(0, idx), "unverified 'All tests pass' claim without test command or output")
  }

  const prShapeRegister = opts.prBody === true || opts.commitMsg === true
  if (prShapeRegister) {
    const shapeInput = lines.map((line, idx) => (isCommitArtifactLine(idx) ? line : ""))
    const shape = computeProseShapeFeatures(shapeInput)
    const shapeSignals = evaluatePrShape(shape)
    if (shapeSignals.length > 0) {
      const shapeIdx = shapeSignals.includes("scaffolded-impersonal-bullets") ? shape.canonical_heading_line : shape.first_shape_line
      push(
        "prose/pr-shape",
        Math.max(0, shapeIdx),
        `structural PR-shape signals: ${shapeSignals.join(",")} (${shape.bullet_count} bullets, ${shape.canonical_pr_heading_count} canonical headings, specificity ${shape.specificity_density.toFixed(1)}/100w, pronouns ${shape.pronoun_density.toFixed(1)}/100w)`,
        "advisory",
      )
    }
  }

  const docShapeRegister = !prShapeRegister && DOC_SHAPE_FILE_RE.test(normRel) && !isChangelog && !DOC_SHAPE_TEMPLATE_RE.test(normRel)
  if (docShapeRegister) {
    const shape = computeProseShapeFeatures(lines)
    const shapeSignals = evaluateDocShape(shape)
    if (shapeSignals.length > 0) {
      push(
        "prose/doc-shape",
        Math.max(0, shape.first_shape_line),
        `structural document-shape signals: ${shapeSignals.join(",")} (scaffold ${shape.scaffold_ratio.toFixed(2)}, colons ${shape.colon_density.toFixed(1)}/100w, ${shape.bullet_count} bullets, mean bullet ${shape.bullet_mean_words.toFixed(1)} words)`,
        "advisory",
      )
    }
  }

  if (opts.rhythm === true && !isChangelog) {
    for (const rf of computeRhythmFindings(normRel, proseBodyLines)) {
      if (!fileAllows.has("*") && !fileAllows.has(rf.rule)) findings.push(rf)
    }
  }

  findings.push(...computeDocumentFindings(normRel, proseBodyEntries, lines, fileAllows))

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
