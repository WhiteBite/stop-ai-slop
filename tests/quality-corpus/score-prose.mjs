#!/usr/bin/env node
// Measures prose-rule agreement and rhythm-signal separation against corpus.json.
import { readFileSync, writeFileSync, existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { deflateRawSync } from "node:zlib"
import { AGGREGATE_SCORE_THRESHOLD, AGGREGATE_UNIFORMITY_WEIGHT, checkProseText, collectMaskedProseEntries, computeAggregateProseScore } from "../../skill/scripts/src/layers/prose/checks.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const CORPUS_PATH = join(HERE, "corpus.json")
const BASELINE_PATH = join(HERE, "prose-baseline.json")
const WORD_RE = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu

function usage() {
  console.error("usage: node tests/quality-corpus/score-prose.mjs [--write | --check]")
  return 2
}

function blank() {
  return { tp: 0, fn: 0, fp: 0, tn: 0 }
}

function blankSplitStats() {
  return { all: blank(), dev: blank(), holdout: blank() }
}

function rates(s) {
  const ratio = (a, b) => (b === 0 ? null : a / b)
  return {
    ...s,
    precision: ratio(s.tp, s.tp + s.fp),
    recall: ratio(s.tp, s.tp + s.fn),
    fpr: ratio(s.fp, s.fp + s.tn),
  }
}

function maskedBodyLines(lines) {
  const out = []
  let inFence = false
  for (const line of lines) {
    const trimmed = line.trim()
    if (/^(?:`{3,}|~{3,})/.test(trimmed)) {
      inFence = !inFence
      continue
    }
    if (inFence || trimmed.startsWith("#") || trimmed.startsWith("|")) continue
    out.push(
      line
        .replace(/`[^`]*`/g, " ")
        .replace(/https?:\/\/\S+/g, " ")
        .replace(/<!--[\s\S]*?-->/g, " ")
        .replace(/«[^»]{1,120}»/g, " ")
        .replace(/"[^"\n]{1,120}"/g, " "),
    )
  }
  return out
}

function rhythmMetrics(lines) {
  const text = maskedBodyLines(lines).join("\n").trim()
  const words = text.match(WORD_RE) ?? []
  const sentences = text
    .split(/[.!?]+(?:\s+|$)/)
    .map((s) => (s.match(/[\p{L}\p{N}]+/gu) ?? []).length)
    .filter((n) => n >= 4)
  let cv = null
  if (sentences.length >= 8) {
    const mean = sentences.reduce((a, b) => a + b, 0) / sentences.length
    const variance = sentences.reduce((a, b) => a + (b - mean) ** 2, 0) / sentences.length
    cv = mean > 0 ? Math.sqrt(variance) / mean : 1
  }
  let mattr = null
  const lowerWords = words.map((w) => w.toLowerCase())
  const win = 50
  if (lowerWords.length >= win * 2) {
    let sumTtr = 0
    const windows = lowerWords.length - win + 1
    for (let i = 0; i < windows; i++) {
      sumTtr += new Set(lowerWords.slice(i, i + win)).size / win
    }
    mattr = sumTtr / windows
  }
  const buf = Buffer.from(text, "utf8")
  const deflate = buf.length >= 600 ? deflateRawSync(buf).length / buf.length : null
  return { words: words.length, sentences: sentences.length, cv, mattr, deflate }
}

function summarize(values) {
  const nums = values.filter((v) => v !== null && Number.isFinite(v)).sort((a, b) => a - b)
  if (nums.length === 0) return { n: 0, mean: null, median: null, p25: null, p75: null }
  const pick = (q) => nums[Math.min(nums.length - 1, Math.floor((nums.length - 1) * q))]
  return {
    n: nums.length,
    mean: nums.reduce((a, b) => a + b, 0) / nums.length,
    median: pick(0.5),
    p25: pick(0.25),
    p75: pick(0.75),
  }
}

function aucLower(ai, human) {
  const a = ai.filter((v) => v !== null && Number.isFinite(v))
  const h = human.filter((v) => v !== null && Number.isFinite(v))
  if (a.length === 0 || h.length === 0) return null
  let wins = 0
  let ties = 0
  for (const x of a) {
    for (const y of h) {
      if (x < y) wins++
      else if (x === y) ties++
    }
  }
  return (wins + ties / 2) / (a.length * h.length)
}

function measure() {
  const corpus = JSON.parse(readFileSync(CORPUS_PATH, "utf8"))
  const prose = corpus.filter((en) => en.kind === "prose")
  const stats = new Map()
  const disagreements = []
  const rhythmRows = []
  const aggregateRows = []
  const diverseFalsePositives = []
  for (const en of prose) {
    const opts = { ...(en.prose ?? {}) }
    if (opts.rhythm !== false) opts.rhythm = true
    const hits = checkProseText(en.file, en.lines.join("\n"), opts)
    const maskedEntries = collectMaskedProseEntries(en.lines, opts)
    const aggregate = computeAggregateProseScore(maskedEntries.map((entry) => entry.masked))
    const split = en.split === "holdout" ? "holdout" : "dev"
    aggregateRows.push({ id: en.id, cohort: en.provenance === "author-generated-ai" ? "ai" : "human", split, ...aggregate })
    for (const [rule, label] of Object.entries(en.labels ?? {})) {
      if (!stats.has(rule)) stats.set(rule, blankSplitStats())
      const fired = hits.some((h) => h.rule === rule)
      const field = label === "slop" ? (fired ? "tp" : "fn") : fired ? "fp" : "tn"
      stats.get(rule).all[field]++
      stats.get(rule)[split][field]++
      const expected = label === "slop"
      const reason = hits.find((h) => h.rule === rule)?.reason ?? null
      if (fired !== expected) disagreements.push({ id: en.id, rule, label, split, fired, reason })
      if (en.id.startsWith("prose-neg-diverse-") && label === "clean" && fired) diverseFalsePositives.push({ id: en.id, register: en.register, lang: en.lang, rule, reason })
    }
    if ((en.labels ?? {})["prose/rhythm-monotony"] !== undefined) {
      rhythmRows.push({
        id: en.id,
        cohort: en.provenance === "author-generated-ai" ? "ai" : "human",
        intended: en.labels["prose/rhythm-monotony"],
        register: en.register,
        lang: en.lang,
        ...rhythmMetrics(en.lines),
      })
    }
  }

  const rules = {}
  for (const [rule, s] of [...stats.entries()].sort()) {
    rules[rule] = { ...rates(s.all), splits: { dev: rates(s.dev), holdout: rates(s.holdout) } }
  }
  const rhythm = {}
  for (const metric of ["cv", "mattr", "deflate"]) {
    const aiAll = rhythmRows.filter((r) => r.cohort === "ai").map((r) => r[metric])
    const aiSlop = rhythmRows.filter((r) => r.cohort === "ai" && r.intended === "slop").map((r) => r[metric])
    const human = rhythmRows.filter((r) => r.cohort === "human").map((r) => r[metric])
    rhythm[metric] = {
      aiAll: summarize(aiAll),
      aiSlop: summarize(aiSlop),
      human: summarize(human),
      aucLowerAiAllVsHuman: aucLower(aiAll, human),
      aucLowerAiSlopVsHuman: aucLower(aiSlop, human),
    }
  }
  const positives = prose.filter((en) => en.provenance === "author-generated-ai").length
  const negatives = prose.length - positives
  const aiScores = aggregateRows.filter((row) => row.cohort === "ai").map((row) => row.score).sort((a, b) => a - b)
  const humanScores = aggregateRows.filter((row) => row.cohort === "human").map((row) => row.score).sort((a, b) => a - b)
  const splitAggregate = {}
  for (const split of ["dev", "holdout"]) {
    const rows = aggregateRows.filter((row) => row.split === split)
    const ai = rows.filter((row) => row.cohort === "ai").map((row) => row.score)
    const human = rows.filter((row) => row.cohort === "human").map((row) => row.score)
    splitAggregate[split] = {
      aiCount: ai.length,
      humanCount: human.length,
      truePositivesAtThreshold: ai.filter((score) => score >= AGGREGATE_SCORE_THRESHOLD).length,
      falsePositivesAtThreshold: human.filter((score) => score >= AGGREGATE_SCORE_THRESHOLD).length,
      humanMax: human.length === 0 ? null : Math.max(...human),
    }
  }
  const aggregate = {
    threshold: AGGREGATE_SCORE_THRESHOLD,
    uniformityWeight: AGGREGATE_UNIFORMITY_WEIGHT,
    ai: { ...summarize(aiScores), max: aiScores.at(-1) ?? null, scores: aiScores },
    human: { ...summarize(humanScores), max: humanScores.at(-1) ?? null, scores: humanScores },
    truePositivesAtThreshold: aiScores.filter((score) => score >= AGGREGATE_SCORE_THRESHOLD).length,
    falsePositivesAtThreshold: humanScores.filter((score) => score >= AGGREGATE_SCORE_THRESHOLD).length,
    maxZeroFpTruePositives: aiScores.filter((score) => score > (humanScores.at(-1) ?? Number.NEGATIVE_INFINITY)).length,
    splits: splitAggregate,
  }
  const diverseRows = aggregateRows.filter((row) => row.id.startsWith("prose-neg-diverse-"))
  const diverseNegatives = {
    documents: diverseRows.length,
    aggregateFalsePositivesAtThreshold: diverseRows.filter((row) => row.score >= AGGREGATE_SCORE_THRESHOLD).length,
    ruleFalsePositives: diverseFalsePositives,
  }
  return {
    baselineMeaning: "measured baseline, not a target",
    documents: { total: prose.length, aiPositives: positives, humanNegatives: negatives },
    rules,
    rhythm,
    aggregate,
    diverseNegatives,
    disagreements,
  }
}

function fmtPct(x) {
  return x === null ? "n/a" : `${(x * 100).toFixed(1)}%`
}

function printReport(m) {
  console.log(`prose corpus: ${m.documents.total} documents (${m.documents.aiPositives} AI positives, ${m.documents.humanNegatives} human negatives)`)
  console.log("\n== prose rules ==")
  for (const [rule, s] of Object.entries(m.rules)) {
    console.log(`${rule.padEnd(28)} TP=${String(s.tp).padStart(3)} FN=${String(s.fn).padStart(3)} FP=${String(s.fp).padStart(3)} TN=${String(s.tn).padStart(3)} P=${fmtPct(s.precision).padStart(6)} R=${fmtPct(s.recall).padStart(6)} FPR=${fmtPct(s.fpr).padStart(6)}`)
    for (const split of ["dev", "holdout"]) {
      const part = s.splits[split]
      console.log(`  ${split.padEnd(26)} TP=${String(part.tp).padStart(3)} FN=${String(part.fn).padStart(3)} FP=${String(part.fp).padStart(3)} TN=${String(part.tn).padStart(3)} P=${fmtPct(part.precision).padStart(6)} R=${fmtPct(part.recall).padStart(6)} FPR=${fmtPct(part.fpr).padStart(6)}`)
    }
  }
  console.log("\n== rhythm separation (lower means AI-like; AUC 1.0 perfect separation, 0.5 random) ==")
  for (const [metric, r] of Object.entries(m.rhythm)) {
    console.log(`${metric}: aiAll mean=${r.aiAll.mean?.toFixed(3) ?? "n/a"} aiSlop mean=${r.aiSlop.mean?.toFixed(3) ?? "n/a"} human mean=${r.human.mean?.toFixed(3) ?? "n/a"} AUC(all)=${r.aucLowerAiAllVsHuman?.toFixed(3) ?? "n/a"} AUC(slop)=${r.aucLowerAiSlopVsHuman?.toFixed(3) ?? "n/a"}`)
  }
  const ag = m.aggregate
  console.log(`\n== aggregate score (threshold ${ag.threshold.toFixed(2)}) ==`)
  console.log(`AI scores: ${ag.ai.scores.map((v) => v.toFixed(2)).join(" ")}`)
  console.log(`human scores: ${ag.human.scores.map((v) => v.toFixed(2)).join(" ")}`)
  console.log(`AI median=${ag.ai.median?.toFixed(2) ?? "n/a"} human max=${ag.human.max?.toFixed(2) ?? "n/a"} TP=${ag.truePositivesAtThreshold} FP=${ag.falsePositivesAtThreshold} max-zero-FP-TP=${ag.maxZeroFpTruePositives}`)
  for (const split of ["dev", "holdout"]) {
    const part = ag.splits[split]
    console.log(`${split}: AI n=${part.aiCount} human n=${part.humanCount} TP=${part.truePositivesAtThreshold} FP=${part.falsePositivesAtThreshold} humanMax=${part.humanMax?.toFixed(2) ?? "n/a"}`)
  }
  const diverse = m.diverseNegatives
  console.log(`\n== diverse human negatives ==`)
  console.log(`documents=${diverse.documents} aggregateFP=${diverse.aggregateFalsePositivesAtThreshold} labeledRuleFP=${diverse.ruleFalsePositives.length}`)
  for (const fp of diverse.ruleFalsePositives) console.log(`${fp.id} ${fp.register} ${fp.rule}: ${fp.reason}`)
  console.log(`\n${m.disagreements.length} label disagreements`)
}

function check(m) {
  if (!existsSync(BASELINE_PATH)) {
    console.error("prose baseline missing; run node tests/quality-corpus/score-prose.mjs --write")
    return 1
  }
  const baseline = JSON.parse(readFileSync(BASELINE_PATH, "utf8"))
  const failures = []
  for (const [rule, base] of Object.entries(baseline.rules ?? {})) {
    const now = m.rules[rule]
    if (!now) {
      failures.push(`${rule}: no labeled cases`)
      continue
    }
    if (now.fn > base.fn) failures.push(`${rule}: FN ${now.fn} > baseline ${base.fn}`)
    if (now.fp > base.fp) failures.push(`${rule}: FP ${now.fp} > baseline ${base.fp}`)
  }
  if ((m.documents.aiPositives ?? 0) < (baseline.documents?.aiPositives ?? 0)) failures.push("AI positive count regressed")
  if ((m.documents.humanNegatives ?? 0) < (baseline.documents?.humanNegatives ?? 0)) failures.push("human negative count regressed")
  if (failures.length > 0) {
    console.error(`prose corpus gate FAILED: ${failures.join("; ")}`)
    return 1
  }
  console.log("prose corpus gate: passed against measured baseline (baseline-not-target)")
  return 0
}

const args = process.argv.slice(2)
if (args.length > 1 || (args[0] !== undefined && !["--write", "--check"].includes(args[0]))) process.exit(usage())
const measured = measure()
printReport(measured)
if (args[0] === "--write") {
  writeFileSync(BASELINE_PATH, JSON.stringify(measured, null, 1) + "\n")
  console.log(`prose-baseline.json written (${measured.documents.total} documents)`)
}
if (args[0] === "--check") process.exitCode = check(measured)
