#!/usr/bin/env node
// Merges corpus fragments into corpus.json; every third entry per rule -> holdout.
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { SYNTHETIC } from "./synthetic.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const load = (name) => JSON.parse(readFileSync(join(HERE, name), "utf8"))

function build() {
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
