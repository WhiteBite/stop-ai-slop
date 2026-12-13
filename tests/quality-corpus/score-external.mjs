#!/usr/bin/env node
// Measures the committed prose detector against the compact external validation corpus.
import { readFileSync, writeFileSync, existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { AGGREGATE_SCORE_THRESHOLD, checkProseText, collectMaskedProseEntries, computeAggregateProseScore } from "../../skill/scripts/src/layers/prose/checks.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const CORPUS_PATH = join(HERE, "external-validation-corpus.json")
const RESULTS_PATH = join(HERE, "external-validation-results.json")

function blank() {
  return { tp: 0, fn: 0, fp: 0, tn: 0 }
}

function finalize(s) {
  const ratio = (a, b) => (b === 0 ? null : a / b)
  return {
    ...s,
    precision: ratio(s.tp, s.tp + s.fp),
    recall: ratio(s.tp, s.tp + s.fn),
    fpr: ratio(s.fp, s.fp + s.tn),
    accuracy: ratio(s.tp + s.tn, s.tp + s.tn + s.fp + s.fn),
  }
}

function addConfusion(map, key, positive, predicted) {
  if (!map.has(key)) map.set(key, blank())
  const s = map.get(key)
  if (positive && predicted) s.tp++
  else if (positive) s.fn++
  else if (predicted) s.fp++
  else s.tn++
}

function mean(values) {
  return values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length
}

function measure() {
  const entries = JSON.parse(readFileSync(CORPUS_PATH, "utf8"))
  const datasetStats = new Map()
  const raidDomain = new Map()
  const raidModel = new Map()
  const hc3Domain = new Map()
  const ruleHits = new Map()
  const rows = []
  for (const en of entries) {
    const text = en.lines.join("\n")
    const hits = checkProseText(en.file, text, { ...(en.prose ?? {}), rhythm: true })
    const aggregate = computeAggregateProseScore(collectMaskedProseEntries(en.lines, en.prose ?? {}).map((entry) => entry.masked))
    const positive = en.external.cohort === "ai"
    const predicted = hits.some((hit) => hit.rule === "prose/ai-aggregate")
    const dataset = en.external.dataset
    addConfusion(datasetStats, dataset, positive, predicted)
    if (dataset === "raid") {
      addConfusion(raidDomain, en.external.domain, positive, predicted)
      if (positive) addConfusion(raidModel, en.external.model, positive, predicted)
    } else if (dataset === "hc3") {
      addConfusion(hc3Domain, en.external.domain, positive, predicted)
    }
    for (const hit of hits) {
      if (!ruleHits.has(hit.rule)) ruleHits.set(hit.rule, { ai: 0, human: 0 })
      ruleHits.get(hit.rule)[positive ? "ai" : "human"]++
    }
    rows.push({ id: en.id, dataset, cohort: en.external.cohort, model: en.external.model, domain: en.external.domain, words: en.external.words, predicted, score: aggregate.score, signals: aggregate.signals })
  }
  const objectize = (map) => Object.fromEntries([...map.entries()].sort().map(([key, value]) => [key, finalize(value)]))
  const byDataset = objectize(datasetStats)
  const combined = blank()
  for (const s of datasetStats.values()) {
    combined.tp += s.tp
    combined.fn += s.fn
    combined.fp += s.fp
    combined.tn += s.tn
  }
  const positiveScores = rows.filter((row) => row.cohort === "ai").map((row) => row.score)
  const humanScores = rows.filter((row) => row.cohort === "human").map((row) => row.score)
  return {
    generatedAt: new Date().toISOString(),
    detector: { rule: "prose/ai-aggregate", threshold: AGGREGATE_SCORE_THRESHOLD },
    scope: "RAID train attack=none plus HC3 English; vintage detector-authorship lower bound, not production prose precision",
    documents: entries.length,
    overall: finalize(combined),
    byDataset,
    raid: { byDomain: objectize(raidDomain), byAiModelPositiveOnly: objectize(raidModel) },
    hc3: { byDomain: objectize(hc3Domain) },
    aggregateScores: { aiMean: mean(positiveScores), humanMean: mean(humanScores), humanMax: Math.max(...humanScores) },
    ruleHitCounts: Object.fromEntries([...ruleHits.entries()].sort()),
    rows,
  }
}

function pct(x) {
  return x === null ? "n/a" : `${(x * 100).toFixed(1)}%`
}

function line(name, s) {
  return `${name.padEnd(18)} TP=${String(s.tp).padStart(3)} FN=${String(s.fn).padStart(3)} FP=${String(s.fp).padStart(3)} TN=${String(s.tn).padStart(3)} P=${pct(s.precision).padStart(6)} R=${pct(s.recall).padStart(6)} FPR=${pct(s.fpr).padStart(6)}`
}

function printReport(m) {
  console.log(`external validation: ${m.documents} documents; detector=${m.detector.rule} threshold=${m.detector.threshold}`)
  console.log(line("overall", m.overall))
  for (const [name, s] of Object.entries(m.byDataset)) console.log(line(name, s))
  console.log("\nRAID by domain")
  for (const [name, s] of Object.entries(m.raid.byDomain)) console.log(line(name, s))
  console.log("\nRAID AI recall by model")
  for (const [name, s] of Object.entries(m.raid.byAiModelPositiveOnly)) console.log(`${name.padEnd(18)} TP=${String(s.tp).padStart(3)} FN=${String(s.fn).padStart(3)} recall=${pct(s.recall)}`)
  console.log("\nHC3 by domain")
  for (const [name, s] of Object.entries(m.hc3.byDomain)) console.log(line(name, s))
  console.log(`\naggregate means: AI=${m.aggregateScores.aiMean?.toFixed(2) ?? "n/a"} human=${m.aggregateScores.humanMean?.toFixed(2) ?? "n/a"} humanMax=${m.aggregateScores.humanMax?.toFixed(2) ?? "n/a"}`)
  console.log("rule hit counts (documents with any hit):")
  for (const [rule, counts] of Object.entries(m.ruleHitCounts)) console.log(`${rule}: AI=${counts.ai} human=${counts.human}`)
}

const args = process.argv.slice(2)
if (args.length > 1 || (args[0] !== undefined && args[0] !== "--write")) {
  console.error("usage: node tests/quality-corpus/score-external.mjs [--write]")
  process.exit(2)
}
if (!existsSync(CORPUS_PATH)) {
  console.error("external-validation-corpus.json missing; run extract-external-validation.mjs")
  process.exit(2)
}
const measured = measure()
printReport(measured)
if (args[0] === "--write") {
  writeFileSync(RESULTS_PATH, JSON.stringify(measured, null, 1) + "\n")
  console.log("external-validation-results.json written")
}
