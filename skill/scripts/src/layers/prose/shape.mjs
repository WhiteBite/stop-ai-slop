const SHAPE_WORD_RE = /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu
const CANONICAL_PR_HEADINGS = ["summary", "what", "why", "changes", "validation", "tests", "test plan", "impact"]

function wordsIn(text) {
  return text.toLowerCase().replace(/[’‘]/g, "'").match(SHAPE_WORD_RE) ?? []
}

function countMatches(text, re) {
  return (text.match(re) ?? []).length
}

function density(count, words) {
  return words > 0 ? (count * 100) / words : 0
}

function mean(values) {
  return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length
}

export function stripShapeAttributionLines(lines) {
  const kept = lines.filter((line) => {
    if (/^\s*link to devin session\s*:/i.test(line)) return false
    if (/^\s*open in devin desktop\s*:/i.test(line)) return false
    if (/^\s*requested by\s*:/i.test(line)) return false
    if (/devin review found nothing|devin is fixing|follow devin'?s work|findings?\]\([^\n]*app\.devin\.ai\/review|for you to triage/i.test(line)) return false
    return true
  })
  while (kept.length > 0 && (/^\s*$/.test(kept.at(-1)) || /^\s*-{3,}\s*$/.test(kept.at(-1)))) kept.pop()
  return kept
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

function classifyShapeLines(lines) {
  const rows = []
  let inFence = false
  lines.forEach((line, idx) => {
    const trimmed = line.trim()
    if (/^\s*(?:`{3,}|~{3,})/.test(line)) {
      rows.push({ idx, line, kind: "fence" })
      inFence = !inFence
      return
    }
    if (inFence) {
      rows.push({ idx, line, kind: "code" })
      return
    }
    let kind = "prose"
    if (trimmed === "") kind = "blank"
    else if (/^#{1,6}\s+/.test(trimmed)) kind = "heading"
    else if (/^\s*\|/.test(line)) kind = "table"
    else if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) kind = "bullet"
    else if (/^\s*>/.test(line)) kind = "quote"
    else if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) kind = "rule"
    rows.push({ idx, line, kind })
  })
  return rows
}

function blankShapeFrontmatterLines(lines) {
  if (lines[0]?.trim() !== "---") return lines
  const end = lines.findIndex((line, idx) => idx > 0 && line.trim() === "---")
  return lines.map((line, idx) => ((end === -1 || idx <= end) ? "" : line))
}

export function computeProseShapeFeatures(inputLines) {
  const lines = blankShapeFrontmatterLines(stripShapeAttributionLines(inputLines))
  const rows = classifyShapeLines(lines)
  const contentRows = rows.filter((row) => row.kind !== "blank" && row.kind !== "fence" && row.kind !== "code")
  const nonblank = rows.filter((row) => row.line.trim() !== "")
  const bullets = contentRows.filter((row) => row.kind === "bullet").map((row) => {
    const raw = row.line
    const marker = /^\s*((?:[-*+])|(?:\d+[.)]))\s+(.*)$/.exec(raw)
    const text = markdownText(marker?.[2] ?? raw)
    const tokens = wordsIn(text)
    return {
      idx: row.idx,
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
  const headings = contentRows.filter((row) => row.kind === "heading").map((row) => ({ idx: row.idx, text: markdownText(row.line).toLowerCase() }))
  const naturalRows = contentRows.filter((row) => row.kind !== "table")
  const naturalLines = naturalRows.map((row) => markdownText(row.line)).filter(Boolean)
  const naturalText = naturalLines.join("\n")
  const tokens = wordsIn(naturalText)
  const lowerTokens = tokens.map((token) => token.toLowerCase())
  const words = tokens.length
  const linesTotal = Math.max(1, nonblank.length)
  const contentLineCount = Math.max(1, contentRows.length)
  const countToken = (re) => lowerTokens.filter((token) => re.test(token)).length
  const numericTokens = countToken(/^\d+(?:\.\d+)?$/)
  const pathLike = countMatches(naturalText, /(?:^|\s)(?:[\w.-]+\/)+[\w.-]+/g) + countMatches(naturalText, /[\w.-]+\.(?:js|ts|tsx|jsx|py|rb|go|rs|java|kt|cs|cpp|c|h|md|json|ya?ml|toml|sql|html|css)\b/gi)
  const inlineCode = countMatches(lines.join("\n"), /`[^`\n]+`/g)
  const issueRefs = countMatches(lines.join("\n"), /#\d+\b/g)
  const firstPerson = countToken(/^(?:i|we|me|my|mine|our|ours|us)$/)
  const secondPerson = countToken(/^(?:you|your|yours|yourself)$/)
  const contractions = countMatches(naturalText.toLowerCase(), /\b\w+(?:n't|'(?:re|ve|ll|d|m|s|t))\b/g)
  const evidenceNouns = countToken(/^(?:evidence|measured|measurement|exact|exactly|locally|reproducible|inventory|ratchet|boundary|boundaries)$/)
  const headingMatches = (names) => headings.filter((heading) => names.some((name) => heading.text === name || heading.text.startsWith(`${name} `))).length
  const nonCheckboxBullets = bullets.filter((bullet) => !bullet.checkbox)
  const bulletStartCounts = new Map()
  for (const bullet of nonCheckboxBullets) if (bullet.first) bulletStartCounts.set(bullet.first, (bulletStartCounts.get(bullet.first) ?? 0) + 1)
  const maxBulletStart = Math.max(0, ...bulletStartCounts.values())
  const bulletCount = bullets.length
  const bulletWords = bullets.map((bullet) => bullet.words)
  const specificityCount = numericTokens + inlineCode + pathLike + issueRefs
  const headingCount = headings.length
  const bulletLineRatio = bulletCount / contentLineCount
  const headingLineRatio = headingCount / contentLineCount
  const tableLineRatio = rows.filter((row) => row.kind === "table").length / linesTotal
  const canonicalPrHeadingCount = headingMatches(CANONICAL_PR_HEADINGS)
  const firstStructural = contentRows.find((row) => row.kind === "heading" || row.kind === "bullet" || row.kind === "table")
  const firstCanonicalHeading = headings.find((heading) => CANONICAL_PR_HEADINGS.some((name) => heading.text === name || heading.text.startsWith(`${name} `)))
  return {
    words,
    content_line_count: contentRows.length,
    heading_count: headingCount,
    canonical_pr_heading_count: canonicalPrHeadingCount,
    bullet_count: bulletCount,
    bullet_line_ratio: bulletLineRatio,
    heading_line_ratio: headingLineRatio,
    table_line_ratio: tableLineRatio,
    scaffold_ratio: headingLineRatio + bulletLineRatio + tableLineRatio,
    bold_label_bullet_ratio: nonCheckboxBullets.length === 0 ? 0 : nonCheckboxBullets.filter((bullet) => bullet.boldLabel).length / nonCheckboxBullets.length,
    bold_label_bullets: nonCheckboxBullets.filter((bullet) => bullet.boldLabel).length,
    bullet_terminal_period_ratio: nonCheckboxBullets.length === 0 ? 0 : nonCheckboxBullets.filter((bullet) => bullet.terminal).length / nonCheckboxBullets.length,
    bullet_mean_words: mean(bulletWords),
    bullet_parallel_start_ratio: nonCheckboxBullets.length === 0 ? 0 : maxBulletStart / nonCheckboxBullets.length,
    nested_bullet_ratio: bulletCount === 0 ? 0 : bullets.filter((bullet) => bullet.indent >= 2).length / bulletCount,
    numbered_bullet_ratio: bulletCount === 0 ? 0 : bullets.filter((bullet) => bullet.numbered).length / bulletCount,
    checkbox_ratio: bulletCount === 0 ? 0 : bullets.filter((bullet) => bullet.checkbox).length / bulletCount,
    colon_density: density(countMatches(naturalText, /:/g), words),
    semicolon_density: density(countMatches(naturalText, /;/g), words),
    numeric_density: density(numericTokens, words),
    inline_code_density: density(inlineCode, words),
    path_density: density(pathLike, words),
    issue_ref_density: density(issueRefs, words),
    specificity_density: density(specificityCount, words),
    evidence_noun_density: density(evidenceNouns, words),
    first_person_density: density(firstPerson, words),
    second_person_density: density(secondPerson, words),
    pronoun_density: density(firstPerson + secondPerson, words),
    contraction_density: density(contractions, words),
    first_shape_line: firstStructural?.idx ?? 0,
    canonical_heading_line: firstCanonicalHeading?.idx ?? firstStructural?.idx ?? 0,
  }
}

export function evaluatePrShape(features) {
  const signals = []
  if (features.canonical_pr_heading_count >= 1 && features.bullet_count >= 4 && features.pronoun_density < 1) signals.push("scaffolded-impersonal-bullets")
  if (features.bullet_count >= 3 && features.semicolon_density >= 1) signals.push("semicolon-dense-bullets")
  if (features.bold_label_bullet_ratio > 0) signals.push("bold-label-bullets")
  if (features.bullet_count >= 4 && features.bullet_terminal_period_ratio >= 0.8 && features.bullet_parallel_start_ratio >= 0.3) signals.push("terminal-parallel-bullets")
  return signals
}

export function evaluateDocShape(features) {
  const signals = []
  if (features.words >= 100 && features.scaffold_ratio >= 0.5 && features.colon_density >= 4.5 && features.bullet_count >= 10 && features.bullet_mean_words <= 15) signals.push("compact-colon-scaffold")
  return signals
}
