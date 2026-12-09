#!/usr/bin/env node
// Scores corpus.json into per-rule TP/FP/FN/TN; labels apply to the named rule only.
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { detectCommentSlop } from "../../skill/scripts/src/detect.mjs"
import { profileFor } from "../../skill/scripts/src/profiles.mjs"
import { RULE_BY_ID } from "../../skill/scripts/src/rules.mjs"
import { checkUiFile, isUiFile } from "../../skill/scripts/src/layers/ui/checks.mjs"
import { UI_RULES } from "../../skill/scripts/src/layers/ui/rules.mjs"
import { checkMetaArtifactText, isMetaArtifactPath } from "../../skill/scripts/src/layers/meta/checks.mjs"
import { META_RULES } from "../../skill/scripts/src/layers/meta/rules.mjs"

const UI_RULE_IDS = new Set(UI_RULES.map((r) => r.id))
const META_RULE_IDS = new Set(META_RULES.map((r) => r.id))

// Gate thresholds pinned to the 2026-11 baseline (FN=0, FP=6); rationale in README.md.
const MAX_FN = 0
const MAX_FP = 8
const args = process.argv.slice(2)
if (args.some((a) => a !== "--check")) {
  console.error("usage: node tests/quality-corpus/score.mjs [--check]")
  process.exit(2)
}
const CHECK = args.includes("--check")

const HERE = dirname(fileURLToPath(import.meta.url))
const corpus = JSON.parse(readFileSync(join(HERE, "corpus.json"), "utf8"))

const blank = () => ({ tp: 0, fn: 0, fp: 0, tn: 0 })
const stats = new Map() // rule -> counts
const bySplit = new Map() // split -> rule -> counts
const byLang = new Map() // ext -> rule -> counts
const disagreements = []

// ui/token-* rules need a project theme; uiProject is the JSON-safe ctx shape.
const uiProjectCtx = (p) => {
  if (p == null) return {}
  return {
    projectCtx: {
      cssVars: new Map(p.cssVars ?? []),
      allowTokens: new Set(p.allowTokens ?? []),
      sources: p.sources ?? [],
      designMd: p.designMd ?? null,
      tokens: new Map(p.tokens ?? []),
    },
  }
}

const bump = (map, key, sub, field) => {
  if (!map.has(key)) map.set(key, new Map())
  const m = map.get(key)
  if (!m.has(sub)) m.set(sub, blank())
  m.get(sub)[field]++
}

for (const en of corpus) {
  const isUi = UI_RULE_IDS.has(en.rule)
  const isMeta = META_RULE_IDS.has(en.rule)
  const profile = isUi || isMeta ? null : profileFor(en.file)
  if (!isUi && !isMeta && profile === null) {
    disagreements.push({ id: en.id, problem: `no profile for ${en.file}` })
    continue
  }
  if (!isUi && !isMeta && !RULE_BY_ID.has(en.rule)) {
    disagreements.push({ id: en.id, problem: `unknown rule ${en.rule}` })
    continue
  }
  if (isUi && !isUiFile(en.file)) {
    disagreements.push({ id: en.id, problem: `ui rule ${en.rule} on non-ui file ${en.file}` })
    continue
  }
  const hits = isUi
    ? checkUiFile(en.file, en.lines.join("\n"), uiProjectCtx(en.uiProject))
    : isMeta
      ? isMetaArtifactPath(en.file, en.metaPaths ?? [])
        ? checkMetaArtifactText(en.file, en.lines.join("\n"), {})
        : []
      : detectCommentSlop(en.lines, profile, en.diff === true, null, en.options ?? null)
  const fired = hits.some((h) => h.rule === en.rule)
  const field = en.label === "slop" ? (fired ? "tp" : "fn") : fired ? "fp" : "tn"
  if (!stats.has(en.rule)) stats.set(en.rule, blank())
  stats.get(en.rule)[field]++
  bump(bySplit, en.split ?? "train", en.rule, field)
  const ext = en.file.includes(".") ? en.file.split(".").pop() : en.file
  bump(byLang, ext, en.rule, field)
  const expected = en.label === "slop"
  if (fired !== expected) {
    const other = hits.filter((h) => h.rule !== en.rule).map((h) => h.rule)
    disagreements.push({
      id: en.id,
      rule: en.rule,
      label: en.label,
      fired,
      got: hits.find((h) => h.rule === en.rule) ?? null,
      otherFindings: [...new Set(other)],
      provenance: en.provenance,
      note: en.note ?? "",
    })
  }
}

const pct = (a, b) => (b === 0 ? "  n/a" : ((100 * a) / b).toFixed(1) + "%")
const row = (name, s) => {
  const prec = s.tp + s.fp === 0 ? "n/a" : pct(s.tp, s.tp + s.fp)
  const rec = s.tp + s.fn === 0 ? "n/a" : pct(s.tp, s.tp + s.fn)
  const fpr = s.fp + s.tn === 0 ? "n/a" : pct(s.fp, s.fp + s.tn)
  console.log(
    `${name.padEnd(28)} TP=${String(s.tp).padStart(3)} FN=${String(s.fn).padStart(3)} FP=${String(s.fp).padStart(3)} TN=${String(s.tn).padStart(3)}  P=${prec.padStart(6)} R=${rec.padStart(6)} FPR=${fpr.padStart(6)}`,
  )
}

console.log(`quality corpus: ${corpus.length} entries`)
console.log("\n== per rule (all splits) ==")
const totals = blank()
for (const rule of [...stats.keys()].sort()) {
  row(rule, stats.get(rule))
  for (const k of ["tp", "fn", "fp", "tn"]) totals[k] += stats.get(rule)[k]
}
console.log("-".repeat(100))
row("TOTAL", totals)

for (const split of ["train", "holdout"]) {
  console.log(`\n== split: ${split} ==`)
  const t = blank()
  for (const [rule, s] of [...(bySplit.get(split) ?? new Map()).entries()].sort()) {
    row(rule, s)
    for (const k of ["tp", "fn", "fp", "tn"]) t[k] += s[k]
  }
  console.log("-".repeat(100))
  row("TOTAL", t)
}

console.log("\n== disagreements (label vs detector) ==")
for (const d of disagreements) {
  console.log(
    `${d.id} [${d.rule}] label=${d.label} fired=${d.fired} prov=${d.provenance}${d.note ? " — " + d.note : ""}`,
  )
  if (d.got) console.log(`   hit: ${JSON.stringify(d.got.lines?.[0] ?? "").slice(0, 140)}`)
  if (d.otherFindings?.length) console.log(`   other rules fired: ${d.otherFindings.join(", ")}`)
}
console.log(`\n${disagreements.length} disagreements`)

if (CHECK) {
  const failures = []
  if (totals.fn > MAX_FN) failures.push(`FN=${totals.fn} exceeds pinned maximum ${MAX_FN}`)
  if (totals.fp > MAX_FP) failures.push(`FP=${totals.fp} exceeds pinned maximum ${MAX_FP}`)
  if (failures.length > 0) {
    console.error(`quality corpus gate FAILED: ${failures.join("; ")}`)
    process.exitCode = 1
  } else {
    console.log(`quality corpus gate: passed (FN=${totals.fn}<=${MAX_FN}, FP=${totals.fp}<=${MAX_FP})`)
  }
}

console.log(`
== methodology ==
- Labels are per-rule: a "clean" entry asserts only that the named rule stays
  silent; other rules may legitimately fire (see otherFindings above).
- Positives: real detector findings on committed file versions in this repo's
  own git history (provenance git:<commit>:<path>), first lines of real
  agent-written comments blocked by the pre-tool gate (provenance audit:...),
  and hand-written synthetic positives for rules/languages the history does
  not cover (provenance synthetic).
- Negatives: committed files with zero detector findings probing that real
  clean code stays silent (git:...-clean-*), two suspected false positives on
  bidi escape text inside string literals, and synthetic FP probes targeting
  each rule's documented exemptions.
- This corpus is small and partly synthetic; it is NOT a random sample of
  production code. Precision/recall/FPR here measure agreement with the
  author's labels, not production rates. The audit log truncates finding text,
  so audit positives repeat the first line three times to rebuild the run.
- Split: deterministic, every third entry per rule (sorted by id) is holdout.
`)
