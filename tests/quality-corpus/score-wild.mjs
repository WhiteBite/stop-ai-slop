#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { checkProseText, collectMaskedProseEntries, computeAggregateProseScore, AGGREGATE_SCORE_THRESHOLD } from "../../skill/scripts/src/layers/prose/checks.mjs"
import { PROSE_RULES } from "../../skill/scripts/src/layers/prose/rules.mjs"
import { countBy, wordCount } from "./wild-lib.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const RESULTS_PATH = join(HERE, "in-the-wild-results.json")
const REPORT_PATH = join(HERE, "in-the-wild-report.md")
const RULES = PROSE_RULES.map((rule) => rule.id)

function load(name) {
  return JSON.parse(readFileSync(join(HERE, name), "utf8"))
}

function measureEntry(entry, cohort) {
  const options = { ...(entry.prose ?? {}) }
  if (options.rhythm !== false) options.rhythm = true
  const text = entry.lines.join("\n")
  const hits = checkProseText(entry.file, text, options)
  const aggregate = computeAggregateProseScore(collectMaskedProseEntries(entry.lines, entry.prose ?? {}).map((item) => item.masked))
  return {
    id: entry.id,
    cohort,
    register: entry.register,
    lang: entry.lang,
    words: wordCount(text),
    predicted: hits.some((hit) => hit.rule === "prose/ai-aggregate"),
    score: aggregate.score,
    signals: aggregate.signals,
    rules: [...new Set(hits.map((hit) => hit.rule))].sort(),
    hitDetails: hits.map((hit) => ({ rule: hit.rule, line: hit.line, reason: hit.reason })).slice(0, 20),
    provenance: entry.provenance,
    sourceUrl: entry.wild?.sourceUrl,
  }
}

function summarize(rows) {
  const ruleHits = Object.fromEntries(RULES.map((rule) => [rule, 0]))
  for (const row of rows) for (const rule of row.rules) if (rule in ruleHits) ruleHits[rule]++
  const scores = rows.map((row) => row.score).sort((a, b) => a - b)
  const mean = scores.length === 0 ? null : scores.reduce((a, b) => a + b, 0) / scores.length
  return {
    documents: rows.length,
    aggregateHits: rows.filter((row) => row.predicted).length,
    aggregateRecall: rows.length === 0 ? null : rows.filter((row) => row.predicted).length / rows.length,
    anyRuleHits: rows.filter((row) => row.rules.length > 0).length,
    meanScore: mean,
    medianScore: scores.length === 0 ? null : scores[Math.floor((scores.length - 1) / 2)],
    maxScore: scores.at(-1) ?? null,
    ruleHits,
  }
}

function pct(x) {
  return x === null || x === undefined ? "n/a" : `${(x * 100).toFixed(1)}%`
}

function num(x) {
  return x === null || x === undefined ? "n/a" : x.toFixed(2)
}

function evidenceCounts(entries) {
  const out = {}
  for (const entry of entries) {
    for (const key of new Set((entry.wild?.evidence ?? []).map((evidence) => evidence.type))) {
      out[key] = (out[key] ?? 0) + 1
    }
  }
  return Object.fromEntries(Object.entries(out).sort())
}

function table(headers, rows) {
  return [
    `| ${headers.join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.join(" | ")} |`),
  ].join("\n")
}

function report(model) {
  const compositionRows = model.cohorts.map((cohort) => [
    cohort.name,
    cohort.documents,
    Object.entries(cohort.registers).map(([key, value]) => `${key}: ${value}`).join("<br>"),
    Object.entries(cohort.languages).map(([key, value]) => `${key}: ${value}`).join("<br>"),
    cohort.evidence,
  ])
  const recallRows = model.summaries.map((summary) => [
    summary.name,
    summary.documents,
    summary.aggregateHits,
    pct(summary.aggregateRecall),
    summary.anyRuleHits,
    num(summary.meanScore),
    num(summary.medianScore),
    num(summary.maxScore),
  ])
  const ruleRows = RULES.map((rule) => {
    const cells = model.summaries.map((summary) => {
      const count = summary.ruleHits[rule] ?? 0
      return `${count}/${summary.documents} (${pct(summary.documents === 0 ? null : count / summary.documents)})`
    })
    return [rule.replace("prose/", ""), ...cells]
  })
  const missed = model.rows.filter((row) => ["artifact-positive", "agent-written"].includes(row.cohort) && !row.predicted)
  const zeroSignal = missed.filter((row) => row.score === 0).length
  const examples = model.rows.filter((row) => row.cohort !== "caricature-internal" && row.cohort !== "human-internal")
    .filter((row) => row.sourceUrl)
    .slice(0, 12)
    .map((row) => `- [${row.id}](${row.sourceUrl}) — ${row.cohort}, ${row.register}, score ${num(row.score)}, rules: ${row.rules.join(", ") || "none"}`)
  return `# In-the-wild AI prose measurement\n\n`
    + `This corpus is independent of the author-generated caricature positives. Artifact-positive entries are included only when a direct chat residue, repeated ChatGPT citation artifacts, an OAICite residue, or a self-referential AI-authorship claim is visible in the pinned public source. Agent-written entries use GitHub App authorship as provenance. The probable tier is circumstantial and is never counted as ground truth.\n\n`
    + `## Composition\n\n`
    + table(["cohort", "docs", "registers", "languages", "provenance evidence"], compositionRows)
    + `\n\n## Aggregate detector outcome\n\nDetector source: \`${model.detector.sourceRef}\`.\n\n`
    + table(["cohort", "docs", "aggregate hits", "recall/alarm rate", "any rule hit", "mean score", "median", "max"], recallRows)
    + `\n\nThe honest proven-positive recall is the union of artifact-positive and agent-written rows: **${model.proven.aggregateHits}/${model.proven.documents} (${pct(model.proven.aggregateRecall)})** overall and **${model.provenSupported.aggregateHits}/${model.provenSupported.documents} (${pct(model.provenSupported.aggregateRecall)})** on EN/RU rows at threshold ${AGGREGATE_SCORE_THRESHOLD}. The probable tier is reported only as an alarm-rate measurement because authorship is not proven. Human-internal is the existing pinned human corpus, included as a precision-context control rather than an in-the-wild negative sample.\n\n`
    + `## Per-rule document incidence\n\n`
    + table(["rule", ...model.summaries.map((summary) => summary.name)], ruleRows)
    + `\n\n## Miss shape\n\n`
    + `Proven-positive aggregate misses: ${missed.length}. Of those, ${zeroSignal} have aggregate score 0.00; the rest usually carry isolated weak evidence below the construct-plus-threshold design. Short commit messages are expected misses because the prose layer needs more context than a one-line operational message provides.\n\n`
    + `## Provenance examples\n\n`
    + examples.join("\n")
    + `\n\n## Comparison caveats\n\n`
    + `- Caricature-internal incidence is document-level detector incidence on the 87 author-generated positives, not per-construct label recall. It is useful as a like-for-like text-shape comparison only.\n`
    + `- Agent-written rows are the cleanest operational-text measurement because sampling followed app authorship, not detector output. Artifact-tier chat-artifact and ai-fingerprint incidence is partly tautological: those artifacts were selection evidence. The aggregate rule does not count them as sufficient evidence, so the aggregate comparison remains informative.\n`
    + `- The probable tier was selected using measured slop signals; its alarm rate is therefore circular and must not be read as either recall or precision. It is a distribution probe only.\n`
    + `- The artifact corpus is conservative: generic \"I hope this helps\", mentions of AI generation in papers or websites, prompt collections, fenced prompt examples, and AI-generated-code claims without documentation-authorship evidence are excluded.\n`
    + `- RU artifact-positive prose was sought with Russian chat-residue queries, but the inspected high-ranking hits were overwhelmingly meta-documents about prompt artifacts rather than proven AI-written documentation. Remaining language coverage is reported honestly in the composition table.\n`
    + `- GitHub search ordering is live; committed entries are pinned to commitSHA URLs. Re-running collection reproduces the method, while the committed JSON is the stable measurement corpus.\n`
}

function measure() {
  const artifact = load("wild-artifact-positive.json")
  const agent = load("wild-agent-written.json")
  const probable = load("wild-probable.json")
  const caricature = load("prose-positives.json").filter((entry) => entry.provenance === "author-generated-ai")
  const human = [...load("prose-negatives.json"), ...load("prose-negative-diverse.json")]
  const groups = [
    ["artifact-positive", artifact],
    ["agent-written", agent],
    ["probable-not-proven", probable],
    ["caricature-internal", caricature],
    ["human-internal", human],
  ]
  const rows = []
  const summaries = []
  const cohorts = []
  for (const [name, entries] of groups) {
    const measured = entries.map((entry) => measureEntry(entry, name))
    rows.push(...measured)
    summaries.push({ name, ...summarize(measured) })
    cohorts.push({
      name,
      documents: entries.length,
      registers: countBy(entries, (entry) => entry.register),
      languages: countBy(entries, (entry) => entry.lang),
      evidence: name === "artifact-positive" || name === "agent-written" ? Object.entries(evidenceCounts(entries)).map(([key, value]) => `${key}: ${value}`).join("<br>") : name === "probable-not-proven" ? "circumstantial only; excluded from ground truth" : "internal comparison cohort",
    })
  }
  const provenRows = rows.filter((row) => ["artifact-positive", "agent-written"].includes(row.cohort))
  const model = {
    detector: { threshold: AGGREGATE_SCORE_THRESHOLD, rules: RULES, sourceRef: process.env.STOP_AI_SLOP_DETECTOR_REF ?? "working-tree" },
    cohorts,
    summaries,
    proven: summarize(provenRows),
    provenSupported: summarize(provenRows.filter((row) => ["en", "ru"].includes(row.lang))),
    rows,
  }
  return { ...model, report: report(model) }
}

const args = process.argv.slice(2)
if (args.length > 1 || (args[0] !== undefined && !["--write", "--check"].includes(args[0]))) {
  console.error("usage: node tests/quality-corpus/score-wild.mjs [--write | --check]")
  process.exit(2)
}
for (const name of ["wild-artifact-positive.json", "wild-agent-written.json", "wild-probable.json"]) {
  if (!existsSync(join(HERE, name))) {
    console.error(`${name} missing`)
    process.exit(2)
  }
}
const measured = measure()
for (const summary of measured.summaries) console.log(`${summary.name}: docs=${summary.documents} aggregate=${summary.aggregateHits} (${pct(summary.aggregateRecall)}) any=${summary.anyRuleHits}`)
console.log(`proven union: docs=${measured.proven.documents} aggregate=${measured.proven.aggregateHits} (${pct(measured.proven.aggregateRecall)})`)
if (args[0] === "--write") {
  const { report: reportText, ...json } = measured
  writeFileSync(RESULTS_PATH, JSON.stringify(json, null, 1) + "\n")
  writeFileSync(REPORT_PATH, reportText + "\n")
  console.log("in-the-wild-results.json and in-the-wild-report.md written")
} else if (args[0] === "--check") {
  const failures = []
  if (!existsSync(RESULTS_PATH) || !existsSync(REPORT_PATH)) failures.push("measurement artifacts missing")
  const results = existsSync(RESULTS_PATH) ? JSON.parse(readFileSync(RESULTS_PATH, "utf8")) : null
  const reportText = existsSync(REPORT_PATH) ? readFileSync(REPORT_PATH, "utf8") : ""
  const expected = { "artifact-positive": 32, "agent-written": 28, "probable-not-proven": 21 }
  for (const summary of measured.summaries.filter((item) => item.name in expected)) {
    if (summary.documents !== expected[summary.name]) failures.push(`${summary.name}: ${summary.documents} documents, expected ${expected[summary.name]}`)
  }
  if (results?.detector?.sourceRef !== "f000a9ac2e08b895b38271c23bc1432a4e1db8ea") failures.push("results are not pinned to the baseline detector commit")
  if ((results?.rows?.length ?? 0) !== 266) failures.push(`results rows ${results?.rows?.length ?? 0}, expected 266`)
  if (!reportText.includes("**0/60 (0.0%)**")) failures.push("report missing pinned proven-recall headline")
  if (!reportText.includes("55/87 (63.2%)")) failures.push("report missing caricature comparison")
  if (failures.length > 0) {
    console.error(`in-the-wild measurement check FAILED: ${failures.join("; ")}`)
    process.exit(1)
  }
  console.log("in-the-wild measurement artifacts: structurally valid")
}
