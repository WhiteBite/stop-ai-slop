#!/usr/bin/env node
// Evaluates concrete candidate rules discovered from the keyness and structural analyses.
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const HERE = dirname(fileURLToPath(import.meta.url))
const FEATURES_PATH = join(HERE, "structural-document-features.json")
const STRUCTURAL_PATH = join(HERE, "structural-analysis.json")
const OUT_JSON = join(HERE, "candidate-validation.json")
const OUT_MD = join(HERE, "candidate-validation.md")

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"))
}

function round(value) {
  return Math.round(value * 1000) / 1000
}

function hits(rows, test) {
  const matched = rows.filter((row) => test(row.features ?? row))
  return { count: matched.length, total: rows.length, rate: round(matched.length / Math.max(1, rows.length)), ids: matched.map((row) => row.id) }
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function lexicalTest(term) {
  const re = new RegExp(`\\b${escapeRegExp(term).replaceAll(" ", "\\s+")}\\b`, "i")
  return (entry) => re.test(entry.lines.join("\n"))
}

function englishFunctionRatio(entry) {
  const text = entry.lines.join(" ").toLowerCase()
  const words = text.match(/[\p{L}]+/gu) ?? []
  const english = (text.match(/\b(?:the|and|with|for|this|that|you|your|are|is|to|of|in|on|an?|from|by|as|when|now|not)\b/g) ?? []).length
  return english / Math.max(1, words.length)
}

function structuralEvaluation(featureRows, structuralRows, positiveNames, negativeName) {
  const positive = Object.fromEntries(positiveNames.map((name) => [name, hits(featureRows[name], structuralRows.test)]))
  const negative = hits(featureRows[negativeName], structuralRows.test)
  const canon = hits(featureRows.canon98, structuralRows.test)
  const main = positive[positiveNames[0]]
  return {
    positive,
    matchedNegative: negative,
    canon98: canon,
    binaryAuc: round(0.5 + (main.rate - negative.rate) / 2),
    cliffsDelta: round(main.rate - negative.rate),
  }
}

function lexicalEvaluation(cohorts, term, positiveName, negativeName) {
  const test = lexicalTest(term)
  const positiveRows = cohorts[positiveName].map((entry) => ({ id: entry.id, lines: entry.lines }))
  const negativeRows = cohorts[negativeName].map((entry) => ({ id: entry.id, lines: entry.lines }))
  const canonRows = cohorts.canon98raw.map((entry) => ({ id: entry.id, lines: entry.lines }))
  const positive = hits(positiveRows, test)
  const negative = hits(negativeRows, test)
  const canon = hits(canonRows, test)
  return {
    positive: { [positiveName]: positive },
    matchedNegative: negative,
    canon98: canon,
    binaryAuc: round(0.5 + (positive.rate - negative.rate) / 2),
    cliffsDelta: round(positive.rate - negative.rate),
  }
}

function structuralAuc(structural, comparison, feature) {
  return structural.rankings[comparison]?.find((row) => row.feature === feature) ?? null
}

function main() {
  const featureRows = readJson(FEATURES_PATH).cohorts
  const structural = readJson(STRUCTURAL_PATH)
  const agent = readJson(join(HERE, "wild-agent-written.json"))
  const artifacts = readJson(join(HERE, "wild-artifact-positive.json"))
  const humanPrs = readJson(join(HERE, "human-pr-negatives.json"))
  const humanDocs = readJson(join(HERE, "human-document-negatives.json"))
  const canon98raw = [...readJson(join(HERE, "prose-negatives.json")), ...readJson(join(HERE, "prose-negative-diverse.json"))]
  const cohorts = {
    agentPr: agent.filter((entry) => entry.register === "pr-body" && entry.lang === "en" && englishFunctionRatio(entry) >= 0.07),
    artifactDocs: artifacts.filter((entry) => entry.lang === "en"),
    humanPrs,
    humanDocs,
    canon98raw,
  }
  const prCandidates = [
    { id: "pr-bold-label-bullet", kind: "structural", implementable: "regex markdown parse", test: (f) => f.bold_label_bullet_ratio > 0, aucFeature: "bold_label_bullet_ratio", sketch: "any non-checkbox bullet whose text starts with a bold label ending in a colon" },
    { id: "pr-scaffolded-impersonal-bullets", kind: "composite", implementable: "markdown parse + token count", test: (f) => f.canonical_pr_heading_count >= 1 && f.bullet_count >= 4 && f.pronoun_density < 1, aucFeature: "canonical_pr_heading_count", sketch: "canonical heading (Summary/What/Why/Changes/Validation/Tests/Test plan/Impact) + at least 4 bullets + fewer than 1 first/second-person pronoun per 100 words" },
    { id: "pr-semicolon-bullet-density", kind: "composite", implementable: "zero-dep counts", test: (f) => f.semicolon_density >= 1 && f.bullet_count >= 3, aucFeature: "semicolon_density", sketch: "at least 3 bullets and at least 1 semicolon per 100 words" },
    { id: "pr-terminal-parallel-bullets", kind: "composite", implementable: "markdown parse", test: (f) => f.bullet_count >= 4 && f.bullet_terminal_period_ratio >= 0.8 && f.bullet_parallel_start_ratio >= 0.3, aucFeature: "bullet_terminal_period_ratio", sketch: "at least 4 bullets, 80% terminal punctuation, and the most common first token covers 30% of bullets" },
    { id: "pr-long-substantive-bullets", kind: "composite", implementable: "markdown parse", test: (f) => f.bullet_count >= 4 && f.bullet_mean_words >= 20, aucFeature: "bullet_mean_words", sketch: "at least 4 bullets with mean length at least 20 words" },
    { id: "pr-evidence-specificity", kind: "composite", implementable: "small lexicon + specificity counters", test: (f) => f.evidence_noun_density >= 0.5 && f.specificity_density >= 5, aucFeature: "evidence_noun_density", sketch: "evidence lexicon (evidence/measured/measurement/exact/exactly/locally/reproducible/inventory/ratchet/boundary/boundaries) at least 0.5/100 words plus numbers/paths/inline code/issue refs at least 5/100 words" },
    { id: "pr-agent-shape-score", kind: "composite", implementable: "deterministic weighted sum", test: (f) => f.pr_agent_shape >= 2, aucFeature: "pr_agent_shape", sketch: "canonical PR headings + bold-label ratio + terminal-bullet ratio + half evidence density, threshold 2" },
    { id: "pr-exploratory-union-upper-bound", kind: "upper-bound", implementable: "union of three deterministic rules", test: (f) => (f.canonical_pr_heading_count >= 1 && f.bullet_count >= 4 && f.pronoun_density < 1) || f.bold_label_bullet_ratio > 0 || (f.semicolon_density >= 1 && f.bullet_count >= 3), aucFeature: null, sketch: "union of scaffolded impersonal bullets, bold-label bullets, and semicolon-dense bullets; same-data upper bound, not a validated production rule" },
  ]
  const artifactCandidates = [
    { id: "doc-colon-dense-scaffold", kind: "composite", implementable: "markdown parse + punctuation count", test: (f) => f.scaffold_ratio >= 0.5 && f.colon_density >= 2.5, aucFeature: "colon_density", sketch: "headings+bullets+tables cover at least half of content lines and colons occur at least 2.5/100 words" },
    { id: "doc-structured-bullet-document", kind: "composite", implementable: "markdown parse", test: (f) => f.bullet_line_ratio >= 0.4 && f.heading_count >= 4 && f.colon_density >= 2, aucFeature: "bullet_line_ratio", sketch: "at least 40% bullet lines, at least 4 headings, and at least 2 colons/100 words" },
    { id: "doc-many-bullets", kind: "structural", implementable: "markdown parse", test: (f) => f.bullet_count >= 25, aucFeature: "bullet_count", sketch: "at least 25 bullet lines" },
    { id: "doc-specific-scaffold", kind: "composite", implementable: "markdown parse + specificity counters", test: (f) => f.scaffold_ratio >= 0.5 && f.specificity_density >= 4 && f.contraction_density < 0.3, aucFeature: "specificity_density", sketch: "scaffold ratio at least 0.5, specificity at least 4/100 words, contractions below 0.3/100 words" },
    { id: "doc-bold-label-bullet", kind: "structural", implementable: "regex markdown parse", test: (f) => f.bold_label_bullet_ratio > 0, aucFeature: "bold_label_bullet_ratio", sketch: "any non-checkbox bullet matching a bold label followed by a colon" },
    { id: "doc-numbered-instructions", kind: "composite", implementable: "markdown parse", test: (f) => f.numbered_bullet_ratio >= 0.3 && f.bullet_count >= 5, aucFeature: "numbered_bullet_ratio", sketch: "at least 5 bullets with at least 30% numbered" },
    { id: "doc-exploratory-union-upper-bound", kind: "upper-bound", implementable: "union of deterministic rules", test: (f) => (f.scaffold_ratio >= 0.5 && f.colon_density >= 2.5) || (f.bullet_line_ratio >= 0.4 && f.heading_count >= 4 && f.colon_density >= 2) || f.bullet_count >= 25 || f.bold_label_bullet_ratio > 0, aucFeature: null, sketch: "union of colon-dense scaffold, structured bullets, many bullets, and bold labels; same-data upper bound, not a validated production rule" },
  ]
  const prResults = prCandidates.map((candidate) => {
    const evaluation = structuralEvaluation(featureRows, candidate, ["agentPrAll", "agentPrAllCopilot", "agentPrAllDevin"], "humanPr")
    const univariate = candidate.aucFeature ? structuralAuc(structural, "prBodyAllLanguages", candidate.aucFeature) : null
    return { ...candidate, evaluation, univariate }
  })
  const artifactResults = artifactCandidates.map((candidate) => {
    const evaluation = structuralEvaluation(featureRows, candidate, ["artifactDocsAll"], "humanDocs")
    const univariate = candidate.aucFeature ? structuralAuc(structural, "artifactDocsAllLanguages", candidate.aucFeature) : null
    return { ...candidate, evaluation, univariate }
  })
  const lexicalCandidates = []
  for (const [term, comparison] of [["evidence", "pr"], ["already", "pr"], ["summary", "pr"], ["adds", "pr"], ["based", "doc"], ["the repository", "doc"], ["management", "doc"], ["clone the repository", "doc"]]) {
    const positiveName = comparison === "pr" ? "agentPr" : "artifactDocs"
    const negativeName = comparison === "pr" ? "humanPrs" : "humanDocs"
    lexicalCandidates.push({ id: `lexical-${term.replaceAll(" ", "-")}`, kind: "lexical", term, comparison, implementable: "zero-dep regex", evaluation: lexicalEvaluation(cohorts, term, positiveName, negativeName) })
  }
  const out = {
    generatedBy: "node tests/quality-corpus/validate-candidates.mjs",
    caveat: "Candidates and thresholds were selected after inspecting the same small cohorts; same-cohort unions are exploratory upper bounds, not validated production recall.",
    prResults,
    artifactResults,
    lexicalCandidates,
  }
  writeFileSync(OUT_JSON, JSON.stringify(out, (key, value) => typeof value === "function" ? undefined : value, 1) + "\n")
  writeFileSync(OUT_MD, markdown(out).trimEnd() + "\n")
  console.log("candidate-validation.json/md written")
}

function fmt(hit) {
  return `${hit.count}/${hit.total} (${(hit.rate * 100).toFixed(1)}%)`
}

function candidateRows(rows, positiveLabel) {
  return rows.map((row) => {
    const evaluation = row.evaluation
    const positiveKeys = Object.keys(evaluation.positive)
    const pos = evaluation.positive[positiveKeys[0]]
    const labels = { agentPrAllCopilot: "Copilot", agentPrAllDevin: "Devin", agentPrCopilot: "Copilot", agentPrDevin: "Devin" }
    const stratified = positiveKeys.length > 1 ? positiveKeys.slice(1).map((key) => `${labels[key] ?? key} ${fmt(evaluation.positive[key])}`).join("<br>") : ""
    const auc = `${evaluation.binaryAuc} bin${row.univariate ? ` / ${row.univariate.orientedAuc} univ` : ""}${row.kind === "upper-bound" ? " (oracle-ish)" : ""}`
    return `| ${row.id} | ${row.kind} | ${fmt(pos)} | ${stratified || positiveLabel} | ${fmt(evaluation.matchedNegative)} | ${fmt(evaluation.canon98)} | ${auc} | ${row.sketch.replaceAll("|", "\\|")} |`
  }).join("\n")
}

function markdown(out) {
  const lexicalRows = out.lexicalCandidates.map((row) => {
    const positive = Object.values(row.evaluation.positive)[0]
    return `| ${row.term} | ${row.comparison} | ${fmt(positive)} | ${fmt(row.evaluation.matchedNegative)} | ${fmt(row.evaluation.canon98)} | ${row.evaluation.binaryAuc} |`
  }).join("\n")
  return `# Candidate validation\n\nGenerated by \`validate-candidates.mjs\`. ${out.caveat} Percentages are document incidence. Canon98 is the 98-document pre-existing human corpus; it is not register-matched for full documents or PR bodies, so zero canon FP is supporting evidence rather than a production false-positive estimate.\n\n## PR structural candidates\n\n| candidate | kind | AI incidence | agent split | matched human PR FP | canon98 FP | separation | detection sketch |\n| --- | --- | ---: | --- | ---: | ---: | --- | --- |\n${candidateRows(out.prResults, "all")}\n\n## Artifact structural candidates\n\n| candidate | kind | AI incidence | agent split | matched human doc FP | canon98 FP | separation | detection sketch |\n| --- | --- | ---: | --- | ---: | ---: | --- | --- |\n${candidateRows(out.artifactResults, "all")}\n\n## Lexical candidates\n\n| term | register | AI incidence | matched human FP | canon98 FP | binary AUC |\n| --- | --- | ---: | ---: | ---: | ---: |\n${lexicalRows}\n`
}

main()
