#!/usr/bin/env node
// Merges corpus fragments into corpus.json; every third entry per rule -> holdout.
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { SYNTHETIC } from "./synthetic.mjs"
import { PROSE_RULES } from "../../skill/scripts/src/layers/prose/rules.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const load = (name) => JSON.parse(readFileSync(join(HERE, name), "utf8"))

const PROSE_RULE_IDS = new Set(PROSE_RULES.map((rule) => rule.id))

function validateProse(en) {
  if (en.labels === null || typeof en.labels !== "object" || Array.isArray(en.labels) || Object.keys(en.labels).length === 0) throw new Error(`${en.id}: prose labels must be a non-empty object`)
  for (const [rule, label] of Object.entries(en.labels)) {
    if (!PROSE_RULE_IDS.has(rule)) throw new Error(`${en.id}: unknown prose rule ${rule}`)
    if (!["slop", "clean"].includes(label)) throw new Error(`${en.id}: bad prose label for ${rule}`)
  }
  if (en.patterns !== undefined && (!Array.isArray(en.patterns) || en.patterns.some((p) => typeof p !== "string"))) throw new Error(`${en.id}: bad patterns`)
  if (en.prose !== undefined) {
    if (en.prose === null || typeof en.prose !== "object" || Array.isArray(en.prose)) throw new Error(`${en.id}: bad prose options`)
    for (const key of Object.keys(en.prose)) {
      if (!["prBody", "commitMsg", "rhythm", "protectTerms"].includes(key)) throw new Error(`${en.id}: unknown prose option ${key}`)
    }
  }
}

function build() {
  const entries = [...load("real-positives.json"), ...load("real-negatives.json"), ...SYNTHETIC, ...load("prose-positives.json"), ...load("prose-negatives.json"), ...load("prose-negative-diverse.json")]

  const ids = new Set()
  for (const en of entries) {
    if (typeof en.id !== "string" || ids.has(en.id)) throw new Error(`bad/duplicate id: ${en.id}`)
    ids.add(en.id)
    if (!Array.isArray(en.lines) || typeof en.file !== "string") throw new Error(`${en.id}: bad shape`)
    if (en.kind === "prose") {
      if (en.provenance === "author-generated-ai") en.labels["prose/ai-aggregate"] = "slop"
      if (en.provenance?.startsWith("git-pre2022:")) en.labels["prose/ai-aggregate"] = "clean"
      validateProse(en)
    } else {
      if (en.kind !== undefined) throw new Error(`${en.id}: unknown kind`)
      if (!["slop", "clean"].includes(en.label)) throw new Error(`${en.id}: bad label`)
      if (typeof en.rule !== "string") throw new Error(`${en.id}: bad shape`)
    }
  }

  const byRule = new Map()
  const proseEntries = []
  for (const en of entries) {
    if (en.kind === "prose") {
      proseEntries.push(en)
      continue
    }
    if (!byRule.has(en.rule)) byRule.set(en.rule, [])
    byRule.get(en.rule).push(en)
  }
  for (const list of byRule.values()) list.sort((a, b) => (a.id < b.id ? -1 : 1))
  for (const [rule, list] of byRule) {
    list.forEach((en, i) => {
      en.split = i % 3 === 2 ? "holdout" : "train"
    })
    const h = list.filter((en) => en.split === "holdout").length
    console.log(`${rule}: ${list.length} entries (${h} holdout)`)
  }
  proseEntries.sort((a, b) => (a.id < b.id ? -1 : 1))
  proseEntries.forEach((en, i) => {
    en.split = i % 3 === 2 ? "holdout" : "train"
  })
  if (proseEntries.length > 0) console.log(`prose documents: ${proseEntries.length} entries (${proseEntries.filter((en) => en.split === "holdout").length} holdout)`)
  return { content: JSON.stringify(entries, null, 1) + "\n", count: entries.length }
}

function main(argv) {
  const mode = argv.length === 0 ? "--write" : argv[0]
  if (mode !== "--write" && mode !== "--check") {
    console.error(`unknown flag: ${mode}; usage: node tests/quality-corpus/build-corpus.mjs [--write | --check]`)
    return 2
  }
  const { content, count } = build()
  if (mode === "--check") {
    if (readFileSync(join(HERE, "corpus.json"), "utf8") === content) {
      console.log("corpus: in sync")
      return 0
    }
    console.error("corpus: out of sync with sources; run node tests/quality-corpus/build-corpus.mjs")
    return 1
  }
  writeFileSync(join(HERE, "corpus.json"), content)
  console.log(`corpus.json: ${count} entries`)
  return 0
}

const isMain = (() => {
  try {
    return process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href
  } catch {
    return false
  }
})()
if (isMain) process.exit(main(process.argv.slice(2)))
