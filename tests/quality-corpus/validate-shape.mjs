#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { checkProseText } from "../../skill/scripts/src/layers/prose/checks.mjs"
import { computeProseShapeFeatures } from "../../skill/scripts/src/layers/prose/shape.mjs"
import { WILD_SPLIT_SEED, documentStrataKey, prStrataKey, splitCounts, splitEntries } from "./wild-splits.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT_JSON = join(HERE, "shape-validation.json")
const OUT_MD = join(HERE, "shape-validation.md")

function load(name) {
  return JSON.parse(readFileSync(join(HERE, name), "utf8"))
}

const PR_SIGNALS = [
  {
    id: "pr-scaffolded-impersonal-bullets",
    note: "canonical heading + at least 4 bullets + fewer than 1 first/second-person pronoun per 100 words",
    test: (f) => f.canonical_pr_heading_count >= 1 && f.bullet_count >= 4 && f.pronoun_density < 1,
  },
  {
    id: "pr-bold-label-bullet",
    note: "any non-checkbox bullet starting with a bold label ending in a colon",
    test: (f) => f.bold_label_bullet_ratio > 0,
  },
  {
    id: "pr-semicolon-bullet-density",
    note: "at least 3 bullets and at least 1 semicolon per 100 words",
    test: (f) => f.bullet_count >= 3 && f.semicolon_density >= 1,
  },
  {
    id: "pr-terminal-parallel-bullets",
    note: "at least 4 bullets, 80% terminal punctuation, most common first token covers 30%",
    test: (f) => f.bullet_count >= 4 && f.bullet_terminal_period_ratio >= 0.8 && f.bullet_parallel_start_ratio >= 0.3,
  },
  {
    id: "pr-long-substantive-bullets",
    note: "at least 4 bullets with mean length at least 20 words; not shipped because canon FP exists",
    test: (f) => f.bullet_count >= 4 && f.bullet_mean_words >= 20,
  },
  {
    id: "pr-evidence-specificity",
    note: "evidence lexicon at least 0.5/100 words plus specificity at least 5/100 words; not shipped because human PR FP exists",
    test: (f) => f.evidence_noun_density >= 0.5 && f.specificity_density >= 5,
  },
  {
    id: "pr-agent-shape-score",
    note: "canonical headings + bold-label ratio + terminal-bullet ratio + half evidence density, threshold 2; rejected for human PR FP",
    test: (f) => f.canonical_pr_heading_count + f.bold_label_bullet_ratio + f.bullet_terminal_period_ratio + f.evidence_noun_density / 2 >= 2,
  },
]
PR_SIGNALS.push({
  id: "pr-exploratory-union-upper-bound",
  note: "same-cohort union upper bound, not a production rule",
  test: (f) => PR_SIGNALS.slice(0, 3).some((signal) => signal.test(f)),
})

const DOC_SIGNALS = [
  {
    id: "doc-colon-dense-scaffold",
    note: "scaffold ratio at least 0.5 and colon density at least 2.5/100 words; not shipped as-is because broad scaffold-plus-colon shape overgeneralizes to intentional reference documents",
    test: (f) => f.scaffold_ratio >= 0.5 && f.colon_density >= 2.5,
  },
  {
    id: "doc-compact-colon-scaffold",
    note: "at least 100 words, scaffold ratio at least 0.5, colon density at least 4.5/100 words, at least 10 bullets, mean bullet length at most 15 words; conservative production slice",
    test: (f) => f.words >= 100 && f.scaffold_ratio >= 0.5 && f.colon_density >= 4.5 && f.bullet_count >= 10 && f.bullet_mean_words <= 15,
  },
  {
    id: "doc-structured-bullet-document",
    note: "at least 40% bullet lines, at least 4 headings, at least 2 colons/100 words",
    test: (f) => f.bullet_line_ratio >= 0.4 && f.heading_count >= 4 && f.colon_density >= 2,
  },
  {
    id: "doc-many-bullets",
    note: "at least 25 bullet lines; not shipped because full-document human FP exists",
    test: (f) => f.bullet_count >= 25,
  },
  {
    id: "doc-specific-scaffold",
    note: "scaffold ratio at least 0.5, specificity at least 4/100 words, contractions below 0.3/100 words",
    test: (f) => f.scaffold_ratio >= 0.5 && f.specificity_density >= 4 && f.contraction_density < 0.3,
  },
  {
    id: "doc-bold-label-bullet",
    note: "any non-checkbox bullet matching a bold label followed by a colon",
    test: (f) => f.bold_label_bullet_ratio > 0,
  },
  {
    id: "doc-numbered-instructions",
    note: "at least 5 bullets with at least 30% numbered; not shipped because full-document human FP exists",
    test: (f) => f.bullet_count >= 5 && f.numbered_bullet_ratio >= 0.3,
  },
]
DOC_SIGNALS.push({
  id: "doc-exploratory-union-upper-bound",
  note: "same-cohort union upper bound, not a production rule",
  test: (f) => [DOC_SIGNALS[0], DOC_SIGNALS[2], DOC_SIGNALS[3], DOC_SIGNALS[5]].some((signal) => signal.test(f)),
})

function pct(value) {
  return value === null || value === undefined ? "n/a" : `${(value * 100).toFixed(1)}%`
}

function cellText(cell) {
  return `${cell.hits}/${cell.total} (${pct(cell.rate)})`
}

function emptyCell() {
  return { hits: 0, total: 0, rate: null, hitIds: [] }
}

function incidence(rows, test) {
  const out = { all: emptyCell(), dev: emptyCell(), holdout: emptyCell() }
  for (const row of rows) {
    const split = row.wildSplit === "holdout" ? "holdout" : "dev"
    const hit = test(row) === true
    for (const cell of [out.all, out[split]]) {
      cell.total++
      if (hit) {
        cell.hits++
        cell.hitIds.push(row.id)
      }
    }
  }
  for (const cell of [out.all, out.dev, out.holdout]) cell.rate = cell.total === 0 ? null : cell.hits / cell.total
  return out
}

function actorIncidence(rows, test) {
  const out = {}
  for (const actor of [...new Set(rows.map((row) => row.wild?.agent ?? "unknown"))].sort()) {
    out[actor] = incidence(rows.filter((row) => (row.wild?.agent ?? "unknown") === actor), test)
  }
  return out
}

function shapeRows(entries) {
  return entries.map((entry) => ({ ...entry, shapeFeatures: computeProseShapeFeatures(entry.lines) }))
}

function productionTest(rule) {
  return (entry) => checkProseText(entry.file, entry.lines.join("\n"), entry.prose ?? {}).some((hit) => hit.rule === rule)
}

function measureSignals(rows, signals, negativeRows, canonRows) {
  return Object.fromEntries(signals.map((signal) => [signal.id, {
    note: signal.note,
    positives: incidence(rows, (row) => signal.test(row.shapeFeatures)),
    positiveActors: actorIncidence(rows, (row) => signal.test(row.shapeFeatures)),
    matchedHumanNegatives: incidence(negativeRows, (row) => signal.test(row.shapeFeatures)),
    canonNegatives: incidence(canonRows, (row) => signal.test(row.shapeFeatures)),
  }]))
}

function measureProduction(rule, positiveRows, negativeRows, canonRows) {
  const test = productionTest(rule)
  return {
    positives: incidence(positiveRows, test),
    positiveActors: actorIncidence(positiveRows, test),
    matchedHumanNegatives: incidence(negativeRows, test),
    canonNegatives: incidence(canonRows, test),
  }
}

function table(headers, rows) {
  return [
    `| ${headers.join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.join(" | ")} |`),
  ].join("\n")
}

function splitCells(result) {
  return [cellText(result.positives.dev), cellText(result.positives.holdout), cellText(result.matchedHumanNegatives.dev), cellText(result.matchedHumanNegatives.holdout), cellText(result.canonNegatives.dev), cellText(result.canonNegatives.holdout)]
}

function actorTableRows(measured) {
  const rows = []
  for (const [id, result] of Object.entries(measured)) {
    const actors = Object.keys(result.positiveActors).sort()
    const cells = actors.flatMap((actor) => {
      const part = result.positiveActors[actor]
      return [cellText(part.dev), cellText(part.holdout)]
    })
    rows.push([id, ...cells])
  }
  const actorCount = Math.max(0, ...rows.map((row) => row.length - 1))
  return rows.map((row) => [...row, ...Array(actorCount - (row.length - 1)).fill("")])
}

function report(model) {
  const prRows = Object.entries({ ...model.prSignals, "production: prose/pr-shape": model.prProduction["prose/pr-shape"] })
    .map(([id, result]) => [id, ...splitCells(result), result.note ?? "production advisory rule"])
  const docRows = Object.entries({ ...model.docSignals, "production: prose/doc-shape": model.docProduction["prose/doc-shape"] })
    .map(([id, result]) => [id, ...splitCells(result), result.note ?? "production advisory rule"])
  const actorHeaders = ["signal", ...Object.keys(model.prProduction["prose/pr-shape"].positiveActors).sort().flatMap((actor) => [`${actor} dev`, `${actor} holdout`])]
  const actorRows = actorTableRows({ "production: prose/pr-shape": model.prProduction["prose/pr-shape"] })
  return `# Structural shape validation\n\n`
    + `Versioned candidate definitions are measured against deterministic strata-aware dev/holdout assignments (seed \`${model.seed}\`). This is validation on the same discovery cohorts, not a freshly collected independent cohort; it can falsify overfit rules but cannot prove production precision.\n\n`
    + `## Cohorts\n\n`
    + table(["cohort", "dev", "holdout", "total"], Object.entries(model.cohorts).map(([name, counts]) => [name, counts.dev, counts.holdout, counts.dev + counts.holdout]))
    + `\n\n## PR signals\n\nPositive rows are agent-written PR bodies; matched negatives are pre-2022 human PR bodies. Canon98 is supporting evidence only because it is not register-matched.\n\n`
    + table(["signal", "AI dev", "AI holdout", "human PR dev", "human PR holdout", "canon dev", "canon holdout", "definition / note"], prRows)
    + `\n\n## Production PR actor split\n\n`
    + table(actorHeaders, actorRows)
    + `\n\n## Artifact document signals\n\nPositive rows are artifact-positive documents after production-visible text is measured as-is; matched negatives are full pre-2022 human documents. The small negative cohort is the dominant validity threat.\n\n`
    + table(["signal", "artifact+ dev", "artifact+ holdout", "human doc dev", "human doc holdout", "canon dev", "canon holdout", "definition / note"], docRows)
    + `\n\n## Validation discipline\n\n`
    + `- Production shape rules are advisory/flag evidence only and do not feed \`prose/ai-aggregate\`.\n`
    + `- The production document rule is a narrower high-specificity slice of the broad colon/scaffold candidate; the broad candidate is retained only for comparison.\n`
    + `- Exploratory unions are upper bounds, not production rules.\n`
    + `- Candidates with any observed negative-cohort FP are not shipped as standalone boolean evidence unless a later frozen composite explicitly accounts for that FP.\n`
    + `- A zero FP result here is weak evidence: the discovery cohorts are small, template-confounded, and not newly collected after feature selection.\n`
}

function measure() {
  const prPositive = shapeRows(splitEntries(load("wild-agent-written.json").filter((entry) => entry.register === "pr-body"), prStrataKey))
  const prNegative = shapeRows(splitEntries(load("human-pr-negatives.json"), prStrataKey))
  const docPositive = shapeRows(splitEntries(load("wild-artifact-positive.json"), documentStrataKey))
  const docNegative = shapeRows(splitEntries(load("human-document-negatives.json"), documentStrataKey))
  const canon = shapeRows(splitEntries([...load("prose-negatives.json"), ...load("prose-negative-diverse.json")], documentStrataKey))
  const model = {
    seed: WILD_SPLIT_SEED,
    cohorts: {
      agentPrPositive: splitCounts(prPositive),
      humanPrNegative: splitCounts(prNegative),
      artifactDocPositive: splitCounts(docPositive),
      humanDocNegative: splitCounts(docNegative),
      canonNegative: splitCounts(canon),
    },
    prSignals: measureSignals(prPositive, PR_SIGNALS, prNegative, canon),
    prProduction: { "prose/pr-shape": measureProduction("prose/pr-shape", prPositive, prNegative, canon) },
    docSignals: measureSignals(docPositive, DOC_SIGNALS, docNegative, canon),
    docProduction: { "prose/doc-shape": measureProduction("prose/doc-shape", docPositive, docNegative, canon) },
  }
  return { ...model, report: report(model) }
}

const args = process.argv.slice(2)
if (args.length > 1 || (args[0] !== undefined && !["--write", "--check"].includes(args[0]))) {
  console.error("usage: node tests/quality-corpus/validate-shape.mjs [--write | --check]")
  process.exit(2)
}
for (const name of ["wild-agent-written.json", "human-pr-negatives.json", "wild-artifact-positive.json", "human-document-negatives.json", "prose-negatives.json", "prose-negative-diverse.json"]) {
  if (!existsSync(join(HERE, name))) {
    console.error(`${name} missing`)
    process.exit(2)
  }
}
const measured = measure()
for (const [name, result] of Object.entries(measured.prProduction)) {
  console.log(`${name}: dev=${cellText(result.positives.dev)} holdout=${cellText(result.positives.holdout)} humanPR=${cellText(result.matchedHumanNegatives.all)} canon=${cellText(result.canonNegatives.all)}`)
}
for (const [name, result] of Object.entries(measured.docProduction)) {
  console.log(`${name}: dev=${cellText(result.positives.dev)} holdout=${cellText(result.positives.holdout)} humanDocs=${cellText(result.matchedHumanNegatives.all)} canon=${cellText(result.canonNegatives.all)}`)
}
const expectedJson = JSON.stringify({ ...measured, report: undefined }, null, 1) + "\n"
const expectedReport = measured.report + "\n"
if (args[0] === "--write") {
  writeFileSync(OUT_JSON, expectedJson)
  writeFileSync(OUT_MD, expectedReport)
  console.log("shape-validation.json and shape-validation.md written")
} else if (args[0] === "--check") {
  if (!existsSync(OUT_JSON) || !existsSync(OUT_MD) || readFileSync(OUT_JSON, "utf8") !== expectedJson || readFileSync(OUT_MD, "utf8") !== expectedReport) {
    console.error("shape validation artifacts out of sync")
    process.exit(1)
  }
  console.log("shape validation artifacts: in sync")
}
