#!/usr/bin/env node
// Merges corpus fragments into corpus.json; every third entry per rule -> holdout.
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { SYNTHETIC } from "./synthetic.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const load = (name) => JSON.parse(readFileSync(join(HERE, name), "utf8"))
const entries = [...load("real-positives.json"), ...load("real-negatives.json"), ...SYNTHETIC]

const ids = new Set()
for (const en of entries) {
  if (typeof en.id !== "string" || ids.has(en.id)) throw new Error(`bad/duplicate id: ${en.id}`)
  ids.add(en.id)
  if (!["slop", "clean"].includes(en.label)) throw new Error(`${en.id}: bad label`)
  if (typeof en.rule !== "string" || !Array.isArray(en.lines)) throw new Error(`${en.id}: bad shape`)
}

const byRule = new Map()
for (const en of entries) {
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
writeFileSync(join(HERE, "corpus.json"), JSON.stringify(entries, null, 1) + "\n")
console.log(`corpus.json: ${entries.length} entries`)
