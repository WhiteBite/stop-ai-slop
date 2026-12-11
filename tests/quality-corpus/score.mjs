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
import { checkProseText } from "../../skill/scripts/src/layers/prose/checks.mjs"
import { PROSE_RULES } from "../../skill/scripts/src/layers/prose/rules.mjs"

const UI_RULE_IDS = new Set(UI_RULES.map((r) => r.id))
const META_RULE_IDS = new Set(META_RULES.map((r) => r.id))
const PROSE_RULE_IDS = new Set(PROSE_RULES.map((r) => r.id))

// Gate thresholds pinned to the 2026-11 baseline (FN=0, FP=6); rationale in README.md.
const MAX_COMMENT_FN = 0
const MAX_COMMENT_FP = 8
const args = process.argv.slice(2)
if (args.some((a) => a !== "--check")) {
  console.error("usage: node tests/quality-corpus/score.mjs [--check]")
  process.exit(2)
}
const CHECK = args.includes("--check")

const HERE = dirname(fileURLToPath(import.meta.url))
const corpus = JSON.parse(readFileSync(join(HERE, "corpus.json"), "utf8"))

const blank = () => ({ tp: 0, fn: 0, fp: 0, tn: 0 })
const bySplit = new Map() // kind:split -> rule -> counts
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

const statsByKind = new Map()

function record(en, kind, rule, label, hits) {
  const fired = hits.some((h) => h.rule === rule)
  const field = label === "slop" ? (fired ? "tp" : "fn") : fired ? "fp" : "tn"
  if (!statsByKind.has(kind)) statsByKind.set(kind, new Map())
  const kindStats = statsByKind.get(kind)
  if (!kindStats.has(rule)) kindStats.set(rule, blank())
  kindStats.get(rule)[field]++
  bump(bySplit, `${kind}:${en.split ?? "train"}`, rule, field)
  const ext = kind === "prose" ? `prose-${en.lang ?? "unknown"}` : en.file.includes(".") ? en.file.split(".").pop() : en.file
  bump(byLang, ext, rule, field)
  const expected = label === "slop"
  if (fired !== expected) {
    const other = hits.filter((h) => h.rule !== rule).map((h) => h.rule)
    disagreements.push({
      id: en.id,
      rule,
      label,
      fired,
      got: hits.find((h) => h.rule === rule) ?? null,
      otherFindings: [...new Set(other)],
      provenance: en.provenance,
      note: en.note ?? "",
    })
  }
}

for (const en of corpus) {
  if (en.kind === "prose") {
    if (en.labels === null || typeof en.labels !== "object" || Array.isArray(en.labels)) {
      disagreements.push({ id: en.id, problem: "bad prose labels" })
      continue
    }
    const unknown = Object.keys(en.labels).filter((rule) => !PROSE_RULE_IDS.has(rule))
    if (unknown.length > 0) {
      disagreements.push({ id: en.id, problem: `unknown prose rules ${unknown.join(",")}` })
      continue
    }
    const opts = { ...(en.prose ?? {}) }
    if (opts.rhythm !== false) opts.rhythm = true
    const hits = checkProseText(en.file, en.lines.join("\n"), opts)
    for (const [rule, label] of Object.entries(en.labels)) record(en, "prose", rule, label, hits)
    continue
  }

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
  record(en, "comment", en.rule, en.label, hits)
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

console.log(`quality corpus: ${corpus.length} documents`)
const totalsByKind = new Map()
for (const kind of ["comment", "prose"]) {
  const kindStats = statsByKind.get(kind) ?? new Map()
  if (kindStats.size === 0) continue
  console.log(`\n== ${kind} rules (all splits) ==`)
  const totals = blank()
  for (const rule of [...kindStats.keys()].sort()) {
    row(rule, kindStats.get(rule))
    for (const k of ["tp", "fn", "fp", "tn"]) totals[k] += kindStats.get(rule)[k]
  }
  console.log("-".repeat(100))
  row("TOTAL", totals)
  totalsByKind.set(kind, totals)
}

for (const kind of ["comment", "prose"]) {
  for (const split of ["train", "holdout"]) {
    const key = `${kind}:${split}`
    if (!bySplit.has(key)) continue
    console.log(`\n== ${kind} split: ${split} ==`)
    const t = blank()
    for (const [rule, s] of [...(bySplit.get(key) ?? new Map()).entries()].sort()) {
      row(rule, s)
      for (const k of ["tp", "fn", "fp", "tn"]) t[k] += s[k]
    }
    console.log("-".repeat(100))
    row("TOTAL", t)
  }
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
  const commentTotals = totalsByKind.get("comment") ?? blank()
  if (commentTotals.fn > MAX_COMMENT_FN) failures.push(`comment FN=${commentTotals.fn} exceeds pinned maximum ${MAX_COMMENT_FN}`)
  if (commentTotals.fp > MAX_COMMENT_FP) failures.push(`comment FP=${commentTotals.fp} exceeds pinned maximum ${MAX_COMMENT_FP}`)
  if (failures.length > 0) {
    console.error(`quality corpus gate FAILED: ${failures.join("; ")}`)
    process.exitCode = 1
  } else {
    console.log(`quality corpus gate: passed (comment FN=${commentTotals.fn}<=${MAX_COMMENT_FN}, FP=${commentTotals.fp}<=${MAX_COMMENT_FP})`)
  }
}

console.log(`
== methodology ==
- Labels are per-rule: a "clean" entry asserts only that the named rule stays
  silent; other rules may legitimately fire (see otherFindings above).
- Comment positives: real detector findings on committed file versions in this
  repo's own git history (provenance git:<commit>:<path>), first lines of real
  agent-written comments blocked by the pre-tool gate (provenance audit:...),
  and hand-written synthetic positives for rules/languages the history does
  not cover (provenance synthetic).
- Comment negatives: committed files with zero detector findings probing that
  real clean code stays silent (git:...-clean-*), two suspected false positives
  on bidi escape text inside string literals, and synthetic FP probes targeting
  each rule's documented exemptions.
- Prose entries use per-rule labels in a labels object. Positives are
  AI-written corpus samples (author-generated-ai); negatives are pinned
  pre-2022 documentation excerpts and commit messages (git-pre2022:...).
- This corpus is small and partly synthetic; it is NOT a random sample of
  production code or prose. Precision/recall/FPR here measure agreement with
  the author's labels, not production rates. The audit log truncates finding
  text, so audit positives repeat the first line three times to rebuild the run.
- Split: deterministic. Comment entries use every third entry per rule; prose
  documents use every third document so multi-rule labels stay together.
`)
