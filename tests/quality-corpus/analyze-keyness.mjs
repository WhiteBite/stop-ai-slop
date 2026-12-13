#!/usr/bin/env node
// Computes register-matched lexical keyness for the wild prose cohorts.
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT_JSON = join(HERE, "keyness-analysis.json")
const OUT_MD = join(HERE, "keyness-analysis.md")
const WORD_RE = /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu

function readJson(name) {
  return JSON.parse(readFileSync(join(HERE, name), "utf8"))
}

function proseOnly(lines) {
  const out = []
  let inFence = false
  for (const raw of lines) {
    const line = String(raw)
    if (/^\s*(?:`{3,}|~{3,})/.test(line)) {
      inFence = !inFence
      out.push("\n")
      continue
    }
    if (inFence || /^\s*\|/.test(line) || /^\s*[-+]?={3,}\s*$/.test(line)) {
      out.push("\n")
      continue
    }
    out.push(line
      .replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, " ")
      .replace(/\[([^\]\n]+)\]\([^)\n]*\)/g, "$1")
      .replace(/https?:\/\/\S+/g, " ")
      .replace(/`[^`\n]*`/g, " ")
      .replace(/<[^>\n]+>/g, " ")
      .replace(/\b(?:#\d+|[0-9a-f]{7,40})\b/gi, " "))
  }
  return out.join("\n")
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
    if (types.some((type) => type === "chat-opening-residue")) {
      out = out.replace(/^\s*certainly!?\s+here(?:'s| is| are)\b[^:\n]{0,180}:\s*/i, "")
    }
    if (types.some((type) => type === "chat-closing-residue")) {
      out = out.replace(/\bi hope this helps![\s\S]*$/i, "")
    }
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

function sentenceUnits(text) {
  return text.match(/[^\n.!?]+/g) ?? []
}

function tokensFor(unit) {
  return unit.toLowerCase().replace(/[’‘]/g, "'").match(WORD_RE) ?? []
}

function ngrams(tokens, n) {
  const out = []
  for (let i = 0; i + n <= tokens.length; i++) out.push(tokens.slice(i, i + n).join(" "))
  return out
}

function countNgrams(entries, n) {
  const counts = new Map()
  const docs = new Map()
  let tokenTotal = 0
  let ngramTotal = 0
  for (const entry of entries) {
    const seen = new Set()
    for (const unit of sentenceUnits(proseOnly(entry.lines))) {
      const tokens = tokensFor(unit)
      tokenTotal += tokens.length
      for (const gram of ngrams(tokens, n)) {
        counts.set(gram, (counts.get(gram) ?? 0) + 1)
        docs.set(gram, (docs.get(gram) ?? 0) + (seen.has(gram) ? 0 : 1))
        seen.add(gram)
        ngramTotal++
      }
    }
  }
  return { counts, docs, tokenTotal, ngramTotal, docTotal: entries.length }
}

function aucBinary(positiveRate, negativeRate) {
  return 0.5 + (positiveRate - negativeRate) / 2
}

function compare(positiveEntries, negativeEntries, n) {
  const pos = countNgrams(positiveEntries, n)
  const neg = countNgrams(negativeEntries, n)
  const grams = new Set([...pos.counts.keys(), ...neg.counts.keys()])
  const rows = []
  for (const gram of grams) {
    const posCount = pos.counts.get(gram) ?? 0
    const negCount = neg.counts.get(gram) ?? 0
    const posDocs = pos.docs.get(gram) ?? 0
    const negDocs = neg.docs.get(gram) ?? 0
    if (posCount + negCount < 4) continue
    const posRate = (posCount + 0.5) / (pos.ngramTotal + 0.5)
    const negRate = (negCount + 0.5) / (neg.ngramTotal + 0.5)
    const posDf = posDocs / pos.docTotal
    const negDf = negDocs / neg.docTotal
    rows.push({
      ngram: gram,
      n,
      posCount,
      negCount,
      posDocs,
      negDocs,
      posDocRate: round(posDf),
      negDocRate: round(negDf),
      logRatio: round(Math.log2(posRate / negRate)),
      dfLogRatio: round(Math.log2((posDf + 0.02) / (negDf + 0.02))),
      presenceAuc: round(aucBinary(posDf, negDf)),
      positiveTpr: round(posDf),
      humanFpr: round(negDf),
    })
  }
  rows.sort((a, b) => b.logRatio - a.logRatio || b.posCount - a.posCount)
  const positiveFloor = rows.filter((row) => row.posCount >= 4 && row.posDocs >= 3)
  const negativeFloor = rows.filter((row) => row.negCount >= 4 && row.negDocs >= 3)
  return {
    positiveDocs: pos.docTotal,
    negativeDocs: neg.docTotal,
    positiveTokens: pos.tokenTotal,
    negativeTokens: neg.tokenTotal,
    positiveEnriched: positiveFloor.slice(0, 80),
    negativeEnriched: negativeFloor.slice().sort((a, b) => a.logRatio - b.logRatio || b.negCount - a.negCount).slice(0, 80),
    highestDfContrast: rows
      .filter((row) => row.posDocs + row.negDocs >= 5)
      .sort((a, b) => (b.posDocRate - b.negDocRate) - (a.posDocRate - a.negDocRate))
      .slice(0, 80),
  }
}

function round(value) {
  return Math.round(value * 1000) / 1000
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
  return {
    agentPrEn: agent.filter(englishPr),
    agentPrEnCopilot: agent.filter((entry) => englishPr(entry) && entry.wild?.agent === "copilot-swe-agent"),
    agentPrEnDevin: agent.filter((entry) => englishPr(entry) && entry.wild?.agent === "devin-ai-integration"),
    agentPrEnRaw: agentRaw.filter(englishPr),
    humanPrEn: humanPrs.filter((entry) => entry.lang === "en"),
    artifactEn: artifacts.filter((entry) => entry.lang === "en"),
    artifactEnRaw: artifactsRaw.filter((entry) => entry.lang === "en"),
    humanDocsEn: humanDocuments.filter((entry) => entry.lang === "en"),
    humanDocExcerptsEn: negatives.filter((entry) => entry.lang === "en" && docRegisters.has(entry.register)),
    allHumanEn: negatives.filter((entry) => entry.lang === "en"),
  }
}

function table(rows, n, direction = "positiveEnriched") {
  const comparison = rows[`n${n}`]
  const picked = comparison[direction].slice(0, 18)
  const header = "| ngram | AI df | human df | log2 freq | df contrast | presence AUC |\n| --- | ---: | ---: | ---: | ---: | ---: |"
  const body = picked.map((row) => `| ${row.ngram.replaceAll("|", "\\|")} | ${row.posDocs}/${comparison.positiveDocs} | ${row.negDocs}/${comparison.negativeDocs} | ${row.logRatio} | ${row.dfLogRatio} | ${row.presenceAuc} |`)
  return [header, ...body].join("\n")
}

function markdown(results) {
  const sections = []
  for (const comparison of ["prBody", "artifactDocs"]) {
    const rows = results.comparisons[comparison]
    sections.push(`## ${comparison}\n\nCohort sizes: AI ${rows.n1.positiveDocs}, matched human ${rows.n1.negativeDocs}. Frequency floor for the positive side: total count >=4 in >=3 documents.\n`)
    for (const n of [1, 2, 3]) {
      sections.push(`### ${comparison} positive ${n}-grams\n\n${table(rows, n)}\n`)
      sections.push(`### ${comparison} human-enriched ${n}-grams\n\n${table(rows, n, "negativeEnriched")}\n`)
    }
  }
  return `# Wild prose keyness analysis\n\nGenerated by \`analyze-keyness.mjs\`. Tokenization strips fenced code, tables, links, inline code bodies and issue/SHA literals so the table measures prose wording rather than project identifiers. The canonical comparisons also strip direct provenance residue: Devin session/review lines from agent PRs and the pinned chat-artifact evidence lines from artifact-positive documents. Artifact keyness uses structure-preserving pre-2022 Markdown documents, not the prose-only excerpt negatives; the excerpt comparison remains in the JSON as a corpus-shape control. Raw-attribution comparisons remain in the JSON as controls. Keyness is a smoothed log2 frequency ratio; df contrast is a smoothed log2 document-frequency ratio. Small cohorts make individual rows unstable, so the useful reading is repeated families rather than isolated terms.\n\n${sections.join("\n")}`
}

function main() {
  const cohorts = loadCohorts()
  const comparisons = {}
  const specs = {
    prBody: [cohorts.agentPrEn, cohorts.humanPrEn],
    prBodyCopilot: [cohorts.agentPrEnCopilot, cohorts.humanPrEn],
    prBodyDevin: [cohorts.agentPrEnDevin, cohorts.humanPrEn],
    prBodyRawAttribution: [cohorts.agentPrEnRaw, cohorts.humanPrEn],
    artifactDocs: [cohorts.artifactEn, cohorts.humanDocsEn],
    artifactDocsExcerptNegatives: [cohorts.artifactEn, cohorts.humanDocExcerptsEn],
    artifactDocsRawEvidence: [cohorts.artifactEnRaw, cohorts.humanDocsEn],
  }
  for (const [name, [positive, negative]] of Object.entries(specs)) {
    comparisons[name] = {}
    for (const n of [1, 2, 3]) comparisons[name][`n${n}`] = compare(positive, negative, n)
  }
  const out = {
    generatedBy: "node tests/quality-corpus/analyze-keyness.mjs",
    cohortCounts: Object.fromEntries(Object.entries(cohorts).map(([key, rows]) => [key, rows.length])),
    comparisons,
  }
  writeFileSync(OUT_JSON, JSON.stringify(out, null, 1) + "\n")
  writeFileSync(OUT_MD, markdown({ comparisons }) + "\n")
  console.log(`keyness-analysis.json/md written; cohorts ${JSON.stringify(out.cohortCounts)}`)
}

main()
