#!/usr/bin/env node
// Measures structural and discourse separation in the wild prose cohorts.
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT_JSON = join(HERE, "structural-analysis.json")
const OUT_FEATURES = join(HERE, "structural-document-features.json")
const OUT_MD = join(HERE, "structural-analysis.md")
const WORD_RE = /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu
const ASCII_WORD_RE = /[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g

function readJson(name) {
  return JSON.parse(readFileSync(join(HERE, name), "utf8"))
}

function round(value, digits = 4) {
  return Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : 0
}

function stripAgentAttribution(entry) {
  const lines = entry.lines.filter((line) => {
    if (/^\s*link to devin session\s*:/i.test(line)) return false
    if (/^\s*open in devin desktop\s*:/i.test(line)) return false
    if (/^\s*requested by\s*:/i.test(line)) return false
    if (/devin review found nothing|devin is fixing|follow devin'?s work|findings?\]\([^\n]*app\.devin\.ai\/review|for you to triage/i.test(line)) return false
    return true
  })
  const cleaned = [...lines]
  while (cleaned.length > 0 && (/^\s*$/.test(cleaned.at(-1)) || /^\s*-{3,}\s*$/.test(cleaned.at(-1)))) cleaned.pop()
  return { ...entry, lines: cleaned }
}

function stripArtifactEvidence(entry) {
  const evidenceLines = new Map()
  for (const evidence of entry.wild?.evidence ?? []) {
    if (!evidence.line) continue
    if (!evidenceLines.has(evidence.line)) evidenceLines.set(evidence.line, [])
    evidenceLines.get(evidence.line).push(evidence.type)
  }
  const lines = entry.lines.map((line, index) => {
    const types = evidenceLines.get(index + 1) ?? []
    if (types.some((type) => type === "chatgpt-share-url" || type === "ai-attribution")) return ""
    let out = line
    if (types.some((type) => type === "chat-opening-residue")) out = out.replace(/^\s*certainly!?\s+here(?:'s| is| are)\b[^:\n]{0,180}:\s*/i, "")
    if (types.some((type) => type === "chat-closing-residue")) out = out.replace(/\bi hope this helps![\s\S]*$/i, "")
    if (types.some((type) => type === "oaicite")) out = out.replace(/【oaicite[^\n]*?】/gi, "")
    return out
  })
  return { ...entry, lines }
}

function englishFunctionRatio(entry) {
  const text = entry.lines.join(" ").toLowerCase()
  const words = text.match(/[\p{L}]+/gu) ?? []
  const english = (text.match(/\b(?:the|and|with|for|this|that|you|your|are|is|to|of|in|on|an?|from|by|as|when|now|not)\b/g) ?? []).length
  return english / Math.max(1, words.length)
}

function wordsIn(text) {
  return text.toLowerCase().replace(/[’‘]/g, "'").match(WORD_RE) ?? []
}

function countMatches(text, re) {
  return (text.match(re) ?? []).length
}

function density(count, words) {
  return words > 0 ? count * 100 / words : 0
}

function mean(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0
}

function stdev(values) {
  if (values.length < 2) return 0
  const avg = mean(values)
  return Math.sqrt(mean(values.map((value) => (value - avg) ** 2)))
}

function cv(values) {
  const avg = mean(values)
  return avg > 0 ? stdev(values) / avg : 0
}

function quantile(values, q) {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const pos = (sorted.length - 1) * q
  const base = Math.floor(pos)
  const rest = pos - base
  return sorted[base] + ((sorted[base + 1] ?? sorted[base]) - sorted[base]) * rest
}

function entropy(values, buckets) {
  if (!values.length) return 0
  const counts = new Map()
  for (const value of values) {
    const bucket = Math.min(buckets - 1, Math.floor(value / 5))
    counts.set(bucket, (counts.get(bucket) ?? 0) + 1)
  }
  let out = 0
  for (const count of counts.values()) {
    const p = count / values.length
    out -= p * Math.log2(p)
  }
  return out / Math.log2(buckets)
}

function classifyLines(lines) {
  const rows = []
  let inFence = false
  for (const rawLine of lines) {
    const line = String(rawLine)
    const trimmed = line.trim()
    if (/^\s*(?:`{3,}|~{3,})/.test(line)) {
      rows.push({ line, kind: "fence" })
      inFence = !inFence
      continue
    }
    if (inFence) {
      rows.push({ line, kind: "code" })
      continue
    }
    let kind = "prose"
    if (trimmed === "") kind = "blank"
    else if (/^#{1,6}\s+/.test(trimmed)) kind = "heading"
    else if (/^\s*\|/.test(line)) kind = "table"
    else if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) kind = "bullet"
    else if (/^\s*>/.test(line)) kind = "quote"
    else if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) kind = "rule"
    rows.push({ line, kind })
  }
  return rows
}

function markdownText(line) {
  return line
    .replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, " ")
    .replace(/\[([^\]\n]+)\]\([^)\n]*\)/g, "$1")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, "")
    .replace(/^\s*#{1,6}\s+/, "")
    .replace(/^\s*>\s?/, "")
    .replace(/`([^`\n]*)`/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(\*|_)(.*?)\1/g, "$2")
    .replace(/<[^>\n]+>/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .trim()
}

function splitSentences(text) {
  return (text.match(/[^.!?]+(?:[.!?]+(?:\s+|$)|$)/g) ?? [])
    .map((sentence) => sentence.trim())
    .filter((sentence) => wordsIn(sentence).length >= 2)
}

function ngramRepeatRatio(tokens, n) {
  if (tokens.length < n + 2) return 0
  const counts = new Map()
  let total = 0
  for (let i = 0; i + n <= tokens.length; i++) {
    const gram = tokens.slice(i, i + n).join(" ")
    counts.set(gram, (counts.get(gram) ?? 0) + 1)
    total++
  }
  let repeated = 0
  for (const count of counts.values()) if (count > 1) repeated += count - 1
  return repeated / Math.max(1, total)
}

function longestRun(rows, wanted) {
  let best = 0
  let current = 0
  for (const row of rows) {
    current = row.kind === wanted ? current + 1 : 0
    best = Math.max(best, current)
  }
  return best
}

function analyzeEntry(entry) {
  const rows = classifyLines(entry.lines)
  const lines = rows.map((row) => row.line)
  const contentRows = rows.filter((row) => row.kind !== "blank" && row.kind !== "fence" && row.kind !== "code")
  const nonblank = rows.filter((row) => row.line.trim() !== "")
  const bullets = contentRows.filter((row) => row.kind === "bullet").map((row) => {
    const raw = row.line
    const marker = /^\s*((?:[-*+])|(?:\d+[.)]))\s+(.*)$/.exec(raw)
    const text = markdownText(marker?.[2] ?? raw)
    const tokens = wordsIn(text)
    return {
      indent: /^\s*/.exec(raw)[0].length,
      numbered: /^\s*\d+[.)]/.test(raw),
      checkbox: /^\s*[-*+]\s+\[[ xX]\]\s+/.test(raw),
      boldLabel: /^\s*[-*+]\s+\*\*[^*\n]{1,70}:\*\*/.test(raw),
      text,
      words: tokens.length,
      first: tokens[0] ?? "",
      terminal: /[.!?]["'`)\]]*\s*$/.test(raw.trim()),
    }
  })
  const headings = contentRows.filter((row) => row.kind === "heading").map((row) => markdownText(row.line).toLowerCase())
  const naturalRows = contentRows.filter((row) => row.kind !== "table")
  const naturalLines = naturalRows.map((row) => markdownText(row.line)).filter(Boolean)
  const naturalText = naturalLines.join("\n")
  const tokens = wordsIn(naturalText)
  const asciiTokens = naturalText.match(ASCII_WORD_RE) ?? []
  const lowerTokens = tokens.map((token) => token.toLowerCase())
  const tokenSet = new Set(lowerTokens)
  const sentences = naturalLines.flatMap(splitSentences)
  const sentenceWords = sentences.map((sentence) => wordsIn(sentence).length).filter((count) => count > 0)
  const paragraphs = []
  let current = []
  const closeParagraph = () => {
    if (current.length > 0) paragraphs.push(current)
    current = []
  }
  for (const row of rows) {
    if (row.kind === "blank" || row.kind === "fence" || row.kind === "code" || row.kind === "table" || row.kind === "rule") {
      closeParagraph()
      continue
    }
    current.push(row)
  }
  closeParagraph()
  const paragraphWords = paragraphs.map((chunk) => wordsIn(chunk.map((row) => markdownText(row.line)).join(" ")).length).filter((count) => count > 0)
  const bulletWords = bullets.map((bullet) => bullet.words)
  const nonCheckboxBullets = bullets.filter((bullet) => !bullet.checkbox)
  const bulletStartCounts = new Map()
  for (const bullet of nonCheckboxBullets) if (bullet.first) bulletStartCounts.set(bullet.first, (bulletStartCounts.get(bullet.first) ?? 0) + 1)
  const maxBulletStart = Math.max(0, ...bulletStartCounts.values())
  const sentenceStartCounts = new Map()
  for (const sentence of sentences) {
    const first = wordsIn(sentence)[0] ?? ""
    sentenceStartCounts.set(first, (sentenceStartCounts.get(first) ?? 0) + 1)
  }
  const maxSentenceStart = Math.max(0, ...sentenceStartCounts.values())
  const firstContent = contentRows.find((row) => row.kind !== "rule" && row.kind !== "table")
  const firstNaturalLine = naturalLines[0] ?? ""
  const firstTokens = wordsIn(firstNaturalLine)
  const words = tokens.length
  const linesTotal = Math.max(1, nonblank.length)
  const contentLineCount = Math.max(1, contentRows.length)
  const countToken = (re) => lowerTokens.filter((token) => re.test(token)).length
  const countPhrase = (re) => countMatches(naturalText.toLowerCase(), re)
  const countLines = (re) => naturalLines.filter((line) => re.test(line)).length
  const numericTokens = countToken(/^\d+(?:\.\d+)?$/)
  const versionTokens = countToken(/^\d+\.\d+(?:\.\d+)?$/)
  const pathLike = countMatches(naturalText, /(?:^|\s)(?:[\w.-]+\/)+[\w.-]+/g) + countMatches(naturalText, /[\w.-]+\.(?:js|ts|tsx|jsx|py|rb|go|rs|java|kt|cs|cpp|c|h|md|json|ya?ml|toml|sql|html|css)\b/gi)
  const inlineCode = countMatches(lines.join("\n"), /`[^`\n]+`/g)
  const urls = countMatches(lines.join("\n"), /https?:\/\/\S+/g)
  const issueRefs = countMatches(lines.join("\n"), /#\d+\b/g)
  const firstPerson = countToken(/^(?:i|we|me|my|mine|our|ours|us)$/)
  const secondPerson = countToken(/^(?:you|your|yours|yourself)$/)
  const contractions = countMatches(naturalText.toLowerCase(), /\b\w+(?:n't|'(?:re|ve|ll|d|m|s|t))\b/g)
  const modals = countToken(/^(?:can|could|may|might|must|shall|should|will|would)$/)
  const uncertainty = countToken(/^(?:may|might|could|seems?|appears?|probably|perhaps|possibly|likely|unlikely|should)$/)
  const pastEd = countToken(/^[a-z]+ed$/)
  const ing = countToken(/^[a-z]+ing$/)
  const presentAux = countToken(/^(?:is|are|am|do|does|has|have)$/)
  const passive = countMatches(naturalText.toLowerCase(), /\b(?:is|are|was|were|be|been|being)\s+(?:\w+ly\s+)?[a-z]+ed\b/g)
  const testEvidence = countToken(/^(?:test|tests|testing|tested|coverage|verify|verifies|verified|verification|validate|validated|validation|lint|typecheck|build|passed|passes|failing|failure|regression)$/)
  const evidenceNouns = countToken(/^(?:evidence|measured|measurement|exact|exactly|locally|reproducible|inventory|ratchet|boundary|boundaries)$/)
  const connectiveContrast = countToken(/^(?:however|but|while|whereas|although|though|yet|instead|rather|nevertheless|nonetheless)$/)
  const connectiveAdditive = countToken(/^(?:also|additionally|moreover|furthermore|besides)$/)
  const connectiveCausal = countToken(/^(?:because|since|so|therefore|thus|hence|consequently)$/)
  const nominalizations = countToken(/^[a-z]+(?:tion|sion|ment|ness|ity)$/)
  const adverbs = countToken(/^[a-z]+ly$/)
  const evaluativeAdjectives = countToken(/^(?:robust|comprehensive|seamless|efficient|powerful|flexible|scalable|modern|intuitive|advanced|rich|simple|easy|clean|elegant)$/)
  const gerundBenefit = countPhrase(/\b(?:allowing|enabling|making it|so that|in order to|to ensure|designed to)\b/g)
  const selfReference = countPhrase(/\b(?:this (?:pr|pull request|document|repository|repo|project|change|implementation|update)|the repository|the project)\b/g)
  const explicitPrReference = countPhrase(/\b(?:this pr|this pull request|pull request|your pr)\b/g)
  const directSpeech = countPhrase(/\b(?:please|thanks|thank you|let me know|feel free|i think|i believe|i've|we've)\b/g)
  const canonicalPrHeadings = ["summary", "what", "why", "changes", "validation", "tests", "test plan", "impact"]
  const canonicalReadmeHeadings = ["features", "key features", "installation", "usage", "getting started", "contributing", "license", "table of contents", "overview"]
  const headingMatches = (names) => headings.filter((heading) => names.some((name) => heading === name || heading.startsWith(`${name} `))).length
  const terminalBullets = nonCheckboxBullets.filter((bullet) => bullet.terminal).length
  const boldLabels = nonCheckboxBullets.filter((bullet) => bullet.boldLabel).length
  const bulletCount = bullets.length
  const bulletWordsTotal = bulletWords.reduce((sum, count) => sum + count, 0)
  const bulletStartsEd = nonCheckboxBullets.filter((bullet) => /^[a-z]+ed$/.test(bullet.first)).length
  const bulletStartsBaseVerb = nonCheckboxBullets.filter((bullet) => /^(?:add|adds|update|updates|use|uses|fix|fixes|implement|implements|document|documents|cover|covers|preserve|preserves|replace|replaces|expose|exposes|integrate|integrates|support|supports|report|reports|include|includes)$/.test(bullet.first)).length
  const sentenceLengthsCompact = sentenceWords.filter((count) => count >= 12 && count <= 25).length
  const templateLines = countMatches(lines.join("\n").toLowerCase(), /what kind of change does this pr|pr checklist|please check if your pr|fixed issues\??\s*\|/g)
  const specificityCount = numericTokens + inlineCode + pathLike + issueRefs
  const firstSentenceTokens = wordsIn(sentences[0] ?? "")
  const acronymTokens = (naturalText.match(/\b[A-Z]{2,}\b/g) ?? []).length
  const uppercaseTokens = (naturalText.match(/\b[A-Z][A-Za-z0-9]*\b/g) ?? []).length
  const feature = {
    words,
    nonblank_lines: nonblank.length,
    blank_line_ratio: rows.length ? (rows.length - nonblank.length) / rows.length : 0,
    sentence_count: sentenceWords.length,
    sentence_mean_words: mean(sentenceWords),
    sentence_median_words: quantile(sentenceWords, 0.5),
    sentence_words_cv: cv(sentenceWords),
    sentence_iqr_words: quantile(sentenceWords, 0.75) - quantile(sentenceWords, 0.25),
    sentence_length_entropy: entropy(sentenceWords, 8),
    compact_sentence_ratio: sentenceWords.length ? sentenceLengthsCompact / sentenceWords.length : 0,
    max_sentence_words: Math.max(0, ...sentenceWords),
    paragraph_count: paragraphWords.length,
    paragraph_mean_words: mean(paragraphWords),
    paragraph_words_cv: cv(paragraphWords),
    one_line_paragraph_ratio: paragraphs.length ? paragraphs.filter((chunk) => chunk.length === 1).length / paragraphs.length : 0,
    first_line_words: firstTokens.length,
    first_content_is_heading: firstContent?.kind === "heading" ? 1 : 0,
    starts_summary_heading: /^\s*#{1,6}\s*summary\s*$/i.test(lines.find((line) => line.trim() !== "") ?? "") ? 1 : 0,
    summary_heading_any: headings.some((heading) => heading === "summary" || heading.startsWith("summary ")) ? 1 : 0,
    what_why_headings: headingMatches(["what", "why"]),
    validation_heading: headingMatches(["validation", "tests", "test plan"]),
    changes_heading: headingMatches(["changes"]),
    canonical_pr_heading_count: headingMatches(canonicalPrHeadings),
    canonical_readme_heading_count: headingMatches(canonicalReadmeHeadings),
    heading_count: headings.length,
    heading_line_ratio: headings.length / contentLineCount,
    bullet_count: bulletCount,
    bullet_line_ratio: bulletCount / contentLineCount,
    bullet_word_ratio: words ? bulletWordsTotal / words : 0,
    nested_bullet_ratio: bulletCount ? bullets.filter((bullet) => bullet.indent >= 2).length / bulletCount : 0,
    numbered_bullet_ratio: bulletCount ? bullets.filter((bullet) => bullet.numbered).length / bulletCount : 0,
    checkbox_ratio: bulletCount ? bullets.filter((bullet) => bullet.checkbox).length / bulletCount : 0,
    bold_label_bullet_ratio: nonCheckboxBullets.length ? boldLabels / nonCheckboxBullets.length : 0,
    bold_label_bullets: boldLabels,
    bullet_terminal_period_ratio: nonCheckboxBullets.length ? terminalBullets / nonCheckboxBullets.length : 0,
    bullet_mean_words: mean(bulletWords),
    bullet_words_cv: cv(bulletWords),
    bullet_parallel_start_ratio: nonCheckboxBullets.length ? maxBulletStart / nonCheckboxBullets.length : 0,
    bullet_ed_start_ratio: nonCheckboxBullets.length ? bulletStartsEd / nonCheckboxBullets.length : 0,
    bullet_action_start_ratio: nonCheckboxBullets.length ? bulletStartsBaseVerb / nonCheckboxBullets.length : 0,
    max_bullet_run: longestRun(rows, "bullet"),
    sentence_parallel_start_ratio: sentenceWords.length ? maxSentenceStart / sentenceWords.length : 0,
    repeated_bigram_ratio: ngramRepeatRatio(lowerTokens, 2),
    repeated_trigram_ratio: ngramRepeatRatio(lowerTokens, 3),
    fenced_code_line_ratio: rows.filter((row) => row.kind === "code").length / linesTotal,
    fenced_code_present: rows.some((row) => row.kind === "code") ? 1 : 0,
    table_line_ratio: rows.filter((row) => row.kind === "table").length / linesTotal,
    horizontal_rule_count: rows.filter((row) => row.kind === "rule").length,
    inline_code_density: density(inlineCode, words),
    path_density: density(pathLike, words),
    numeric_density: density(numericTokens, words),
    version_density: density(versionTokens, words),
    issue_ref_density: density(issueRefs, words),
    url_density: density(urls, words),
    specificity_density: density(specificityCount, words),
    test_evidence_density: density(testEvidence, words),
    evidence_noun_density: density(evidenceNouns, words),
    command_result_lines: countLines(/\b(?:passed|passes|fails?|coverage)\b/i),
    first_person_density: density(firstPerson, words),
    second_person_density: density(secondPerson, words),
    pronoun_density: density(firstPerson + secondPerson, words),
    contraction_density: density(contractions, words),
    modal_density: density(modals, words),
    uncertainty_density: density(uncertainty, words),
    past_ed_density: density(pastEd, words),
    ing_density: density(ing, words),
    present_aux_density: density(presentAux, words),
    passive_density: density(passive, words),
    contrastive_connective_density: density(connectiveContrast, words),
    additive_connective_density: density(connectiveAdditive, words),
    causal_connective_density: density(connectiveCausal, words),
    nominalization_density: density(nominalizations, words),
    adverb_ly_density: density(adverbs, words),
    evaluative_adjective_density: density(evaluativeAdjectives, words),
    gerund_benefit_density: density(gerundBenefit, words),
    self_reference_density: density(selfReference, words),
    explicit_pr_reference_density: density(explicitPrReference, words),
    direct_speech_density: density(directSpeech, words),
    lexical_diversity: words ? tokenSet.size / words : 0,
    mean_word_chars: asciiTokens.length ? mean(asciiTokens.map((token) => token.length)) : 0,
    acronym_density: density(acronymTokens, words),
    uppercase_token_density: density(uppercaseTokens, words),
    symbol_density: density(countMatches(naturalText, /[{}<>\\[\]_=+]/g), words),
    emdash_density: density(countMatches(naturalText, /[—–]/g), words),
    nonascii_density: density(countMatches(naturalText, /[^\x00-\x7F]/g), words),
    colon_density: density(countMatches(naturalText, /:/g), words),
    semicolon_density: density(countMatches(naturalText, /;/g), words),
    parenthesis_density: density(countMatches(naturalText, /[()]/g), words),
    question_density: density(countMatches(naturalText, /\?/g), words),
    exclamation_density: density(countMatches(naturalText, /!/g), words),
    opening_action_verb: /^(?:add|adds|added|fix|fixes|fixed|implement|implements|implemented|update|updates|updated|remove|removes|removed|use|uses|used|introduce|introduces|introduced|align|aligns|enable|enables|expose|exposes|document|documents|cover|covers|preserve|preserves|replace|replaces)\b/i.test(firstNaturalLine) ? 1 : 0,
    opens_with_closes_ref: /^\s*closes?\s+#\d+/im.test(lines.join("\n")) ? 1 : 0,
    first_sentence_person: firstSentenceTokens.some((token) => /^(?:i|we|me|my|our|us|you|your)$/.test(token)) ? 1 : 0,
    template_boilerplate_lines: templateLines,
  }
  feature.impersonal_specificity = feature.specificity_density - feature.pronoun_density
  feature.scaffold_ratio = feature.heading_line_ratio + feature.bullet_line_ratio + feature.table_line_ratio
  feature.pr_agent_shape = feature.canonical_pr_heading_count + feature.bold_label_bullet_ratio + feature.bullet_terminal_period_ratio + feature.evidence_noun_density / 2
  feature.readme_scaffold_shape = feature.canonical_readme_heading_count + feature.bullet_line_ratio + feature.numbered_bullet_ratio + feature.gerund_benefit_density / 3
  return feature
}

function auc(positive, negative) {
  let wins = 0
  let ties = 0
  for (const pos of positive) {
    for (const neg of negative) {
      if (pos > neg) wins++
      else if (pos === neg) ties++
    }
  }
  return (wins + ties / 2) / Math.max(1, positive.length * negative.length)
}

function cohenD(positive, negative) {
  const sp = Math.sqrt(((positive.length - 1) * stdev(positive) ** 2 + (negative.length - 1) * stdev(negative) ** 2) / Math.max(1, positive.length + negative.length - 2))
  return sp > 0 ? (mean(positive) - mean(negative)) / sp : 0
}

function seededRandom(seed) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

function sample(values, random) {
  const out = []
  for (let i = 0; i < values.length; i++) out.push(values[Math.floor(random() * values.length)])
  return out
}

function bootstrapAuc(positive, negative, iterations = 300) {
  const random = seededRandom(137821)
  const values = []
  for (let i = 0; i < iterations; i++) values.push(auc(sample(positive, random), sample(negative, random)))
  values.sort((a, b) => a - b)
  return [quantile(values, 0.025), quantile(values, 0.975)]
}

function thresholdMetrics(positive, negative, canonValues, direction) {
  const orient = (value) => direction === "higher" ? value : -value
  const pos = positive.map(orient)
  const neg = negative.map(orient)
  const canon = canonValues.map(orient)
  const all = [...new Set([...pos, ...neg])].sort((a, b) => a - b)
  const candidates = [Infinity, ...all, (all.at(-1) ?? 0) + 1e-9]
  const rows = candidates.map((threshold) => {
    const tpr = pos.filter((value) => value >= threshold).length / Math.max(1, pos.length)
    const fpr = neg.filter((value) => value >= threshold).length / Math.max(1, neg.length)
    const canonFpCount = canon.filter((value) => value >= threshold).length
    return { threshold, tpr, fpr, canonFp: canonFpCount / Math.max(1, canon.length), canonFpCount, youden: tpr - fpr }
  })
  const bestYouden = rows.filter((row) => row.threshold !== Infinity).sort((a, b) => b.youden - a.youden || a.fpr - b.fpr || b.tpr - a.tpr)[0]
  const constrained = {}
  for (const cap of [0.02, 0.05, 0.1]) {
    constrained[`fpr${cap * 100}`] = rows.filter((row) => row.fpr <= cap).sort((a, b) => b.tpr - a.tpr || a.fpr - b.fpr)[0] ?? { threshold: Infinity, tpr: 0, fpr: 0, canonFp: 0, canonFpCount: 0 }
  }
  return { bestYouden, constrained }
}

function summarizeThreshold(row) {
  return {
    threshold: round(row.threshold),
    tpr: round(row.tpr),
    fpr: round(row.fpr),
    canonFp: round(row.canonFp),
    canonFpCount: row.canonFpCount,
  }
}

function rankFeatures(positiveEntries, negativeEntries, canonEntries) {
  const positiveFeatures = positiveEntries.map(analyzeEntry)
  const negativeFeatures = negativeEntries.map(analyzeEntry)
  const canonFeatures = canonEntries.map(analyzeEntry)
  const names = Object.keys(positiveFeatures[0] ?? {}).filter((name) => typeof positiveFeatures[0][name] === "number")
  const rows = []
  for (const name of names) {
    const pos = positiveFeatures.map((feature) => feature[name]).filter(Number.isFinite)
    const neg = negativeFeatures.map((feature) => feature[name]).filter(Number.isFinite)
    const canon = canonFeatures.map((feature) => feature[name]).filter(Number.isFinite)
    if (pos.length < 3 || neg.length < 3 || new Set([...pos, ...neg]).size <= 1) continue
    const rawAuc = auc(pos, neg)
    const direction = rawAuc >= 0.5 ? "higher" : "lower"
    const orientedAuc = Math.max(rawAuc, 1 - rawAuc)
    const orientedPos = direction === "higher" ? pos : pos.map((value) => -value)
    const orientedNeg = direction === "higher" ? neg : neg.map((value) => -value)
    const [ciLow, ciHigh] = bootstrapAuc(orientedPos, orientedNeg)
    const thresholds = thresholdMetrics(pos, neg, canon, direction)
    rows.push({
      feature: name,
      positiveMean: round(mean(pos)),
      negativeMean: round(mean(neg)),
      positiveMedian: round(quantile(pos, 0.5)),
      negativeMedian: round(quantile(neg, 0.5)),
      rawAuc: round(rawAuc),
      orientedAuc: round(orientedAuc),
      aucCiLow: round(ciLow),
      aucCiHigh: round(ciHigh),
      direction,
      cliffsDelta: round(2 * orientedAuc - 1),
      cohenD: round(cohenD(pos, neg), 3),
      bestYouden: summarizeThreshold(thresholds.bestYouden),
      atFpr2: summarizeThreshold(thresholds.constrained.fpr2),
      atFpr5: summarizeThreshold(thresholds.constrained.fpr5),
      atFpr10: summarizeThreshold(thresholds.constrained.fpr10),
    })
  }
  rows.sort((a, b) => b.orientedAuc - a.orientedAuc || Math.abs(b.cohenD) - Math.abs(a.cohenD))
  return rows
}

function loadCohorts() {
  const agentRaw = readJson("wild-agent-written.json")
  const artifactsRaw = readJson("wild-artifact-positive.json")
  const agent = agentRaw.map(stripAgentAttribution)
  const artifacts = artifactsRaw.map(stripArtifactEvidence)
  const humanPrs = readJson("human-pr-negatives.json")
  const negatives = [...readJson("prose-negatives.json"), ...readJson("prose-negative-diverse.json")]
  const humanDocuments = readJson("human-document-negatives.json")
  const docRegisters = new Set(["docs", "readme", "international-docs", "marketing", "conversational-docs"])
  const englishPr = (entry) => entry.register === "pr-body" && entry.lang === "en" && englishFunctionRatio(entry) >= 0.07
  const humanPr = humanPrs.filter((entry) => entry.lang === "en")
  const agentPrAll = agent.filter((entry) => entry.register === "pr-body")
  const agentPr = agent.filter(englishPr)
  const artifactDocsAll = artifacts
  const artifactDocs = artifacts.filter((entry) => entry.lang === "en")
  const humanDocs = humanDocuments.filter((entry) => entry.lang === "en")
  const humanDocExcerpts = negatives.filter((entry) => entry.lang === "en" && docRegisters.has(entry.register))
  const wordCount = (entry) => wordsIn(entry.lines.join("\n")).length
  const inBand = (min, max) => (entry) => {
    const count = wordCount(entry)
    return count >= min && count <= max
  }
  const strictTemplate = (entry) => /what kind of change does this pr|pr checklist|\|\s*q\s*\|/i.test(entry.lines.join("\n"))
  return {
    agentPrAll,
    agentPr,
    agentPrAllCopilot: agentPrAll.filter((entry) => entry.wild.agent === "copilot-swe-agent"),
    agentPrAllDevin: agentPrAll.filter((entry) => entry.wild.agent === "devin-ai-integration"),
    agentPrCopilot: agentPr.filter((entry) => entry.wild?.agent === "copilot-swe-agent"),
    agentPrDevin: agentPr.filter((entry) => entry.wild?.agent === "devin-ai-integration"),
    humanPr,
    humanPrTemplateLight: humanPr.filter((entry) => !strictTemplate(entry)),
    artifactDocsAll,
    artifactDocs,
    humanDocs,
    humanDocExcerpts,
    canon98: negatives,
    prLengthPositive: agentPr.filter(inBand(80, 350)),
    prLengthNegative: humanPr.filter(inBand(80, 350)),
    artifactLengthPositive: artifactDocs.filter(inBand(100, 600)),
    artifactLengthNegative: humanDocs.filter(inBand(100, 600)),
  }
}

function markdown(results) {
  const sections = ["# Structural wild-prose analysis", "", "Generated by `analyze-structural.mjs`. Artifact comparisons use structure-preserving pre-2022 Markdown documents as the canonical human cohort; the prose-only excerpt cohort is reported separately as a corpus-shape control. Scores are univariate only. AUC is oriented so values above 0.5 mean the stated direction separates AI from the matched human cohort; Cliff's delta is the oriented effect size. Threshold rows maximize AI recall under a matched-human false-positive cap, then report the same threshold's false-positive rate on the 98 existing human negatives. Bootstrap intervals are resampling intervals on small cohorts, not proof of generalization.", ""]
  for (const [name, rows] of Object.entries(results.rankings)) {
    sections.push(`## ${name}`, "")
    sections.push("| feature | direction | AI med | human med | AUC | 95% CI | Cliff delta | TPR@5% FPR | canon98 FP@that threshold | best-Youden TPR/FPR/canon |")
    sections.push("| --- | --- | ---: | ---: | ---: | --- | ---: | ---: | ---: | --- |")
    for (const row of rows.slice(0, 25)) {
      sections.push(`| ${row.feature} | ${row.direction} | ${row.positiveMedian} | ${row.negativeMedian} | ${row.orientedAuc} | ${row.aucCiLow}-${row.aucCiHigh} | ${row.cliffsDelta} | ${row.atFpr5.tpr} | ${row.atFpr5.canonFp} | ${row.bestYouden.tpr}/${row.bestYouden.fpr}/${row.bestYouden.canonFp} |`)
    }
    sections.push("")
  }
  return sections.join("\n")
}

function main() {
  const cohorts = loadCohorts()
  const comparisons = {
    prBody: [cohorts.agentPr, cohorts.humanPr],
    prBodyAllLanguages: [cohorts.agentPrAll, cohorts.humanPr],
    prBodyCopilot: [cohorts.agentPrCopilot, cohorts.humanPr],
    prBodyDevin: [cohorts.agentPrDevin, cohorts.humanPr],
    prBodyTemplateLightHuman: [cohorts.agentPr, cohorts.humanPrTemplateLight],
    prBodyLengthOverlap: [cohorts.prLengthPositive, cohorts.prLengthNegative],
    artifactDocs: [cohorts.artifactDocs, cohorts.humanDocs],
    artifactDocsAllLanguages: [cohorts.artifactDocsAll, cohorts.humanDocs],
    artifactDocsExcerptNegatives: [cohorts.artifactDocs, cohorts.humanDocExcerpts],
    artifactDocsLengthOverlap: [cohorts.artifactLengthPositive, cohorts.artifactLengthNegative],
  }
  const rankings = {}
  for (const [name, [positive, negative]] of Object.entries(comparisons)) rankings[name] = rankFeatures(positive, negative, cohorts.canon98)
  const out = {
    generatedBy: "node tests/quality-corpus/analyze-structural.mjs",
    cohortCounts: Object.fromEntries(Object.entries(cohorts).map(([key, rows]) => [key, rows.length])),
    rankings,
  }
  writeFileSync(OUT_JSON, JSON.stringify(out, null, 1) + "\n")
  const featureCohorts = {}
  for (const name of ["agentPrAll", "agentPr", "agentPrAllCopilot", "agentPrAllDevin", "agentPrCopilot", "agentPrDevin", "humanPr", "humanPrTemplateLight", "artifactDocsAll", "artifactDocs", "humanDocs", "humanDocExcerpts", "canon98"]) {
    featureCohorts[name] = cohorts[name].map((entry) => ({ id: entry.id, register: entry.register, provenance: entry.provenance, features: analyzeEntry(entry) }))
  }
  writeFileSync(OUT_FEATURES, JSON.stringify({ generatedBy: out.generatedBy, cohorts: featureCohorts }, null, 1) + "\n")
  writeFileSync(OUT_MD, markdown(out) + "\n")
  console.log(`structural-analysis.json/md/features written; cohorts ${JSON.stringify(out.cohortCounts)}`)
}

main()
