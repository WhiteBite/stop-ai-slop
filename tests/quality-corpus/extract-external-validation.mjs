#!/usr/bin/env node
// Builds a compact stratified RAID/HC3 validation corpus without retaining source datasets.
import { writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT_PATH = join(HERE, "external-validation-corpus.json")
const RAID_MODELS = ["chatgpt", "gpt4", "gpt3", "gpt2", "llama-chat", "mistral", "mistral-chat", "mpt", "mpt-chat", "cohere", "cohere-chat"]
const RAID_DOMAINS = ["abstracts", "books", "news", "reviews", "reddit", "recipes", "wiki", "poetry"]
const HC3_FILES = ["finance", "medicine", "open_qa", "wiki_csai"]
const RAID_AI_PER_CELL = 6
const RAID_HUMAN_PER_DOMAIN = 40
const HC3_QUESTIONS_PER_DOMAIN = 15
const WORD_RE = /[\p{L}\p{N}]+/gu

function hash(text) {
  let h = 2166136261
  for (const ch of text) {
    h ^= ch.codePointAt(0)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function wordCount(text) {
  return (text.match(WORD_RE) ?? []).length
}

async function fetchJson(url, tries = 4) {
  let lastError
  for (let attempt = 0; attempt < tries; attempt++) {
    try {
      const res = await fetch(url, { headers: { "user-agent": "stop-ai-slop-external-validation" }, signal: AbortSignal.timeout(20000) })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return await res.json()
    } catch (error) {
      lastError = error
      await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)))
    }
  }
  throw new Error(`${url}: ${lastError?.message ?? lastError}`)
}

async function mapPool(items, worker, size = 8) {
  const out = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const index = next++
      out[index] = await worker(items[index], index)
    }
  }))
  return out
}

function raidFilterUrl(where, offset, length) {
  const params = new URLSearchParams({ dataset: "liamdugan/raid", config: "raid", split: "train", where, offset: String(offset), length: String(length) })
  return `https://datasets-server.huggingface.co/filter?${String(params).replaceAll("+", "%20")}`
}

function evenlyPicked(rows, wanted, keyFn) {
  const picked = []
  const usedKeys = new Set()
  if (rows.length === 0 || wanted === 0) return picked
  for (let i = 0; i < wanted; i++) {
    const start = Math.floor((i + 0.5) * rows.length / wanted)
    let selected = null
    for (let step = 0; step < rows.length; step++) {
      const row = rows[(start + step) % rows.length]
      const key = keyFn(row)
      if (!usedKeys.has(key)) {
        selected = row
        usedKeys.add(key)
        break
      }
    }
    if (selected) picked.push(selected)
  }
  return picked
}

function raidEntry(row, cohort, index) {
  const text = String(row.generation ?? "").trim()
  const label = cohort === "ai" ? "slop" : "clean"
  return {
    id: `ext-raid-${cohort}-${String(index + 1).padStart(3, "0")}`,
    kind: "prose",
    file: "external.md",
    lines: text.split("\n"),
    labels: { "prose/ai-aggregate": label },
    lang: "en",
    register: `raid-${row.domain}`,
    prose: { rhythm: true },
    provenance: `external:raid-train:${row.id}`,
    external: {
      dataset: "raid",
      cohort,
      model: row.model,
      domain: row.domain,
      attack: row.attack,
      decoding: row.decoding,
      repetitionPenalty: row.repetition_penalty,
      sourceId: row.source_id,
      words: wordCount(text),
    },
    note: "RAID train row with attack=none; external authorship label comes from dataset metadata.",
  }
}

async function sampleRaidCell(model, domain) {
  const where = `"model"='${model}' AND "attack"='none' AND "domain"='${domain}'`
  const first = await fetchJson(raidFilterUrl(where, 0, 1))
  const total = first.num_rows_total ?? 0
  if (total === 0) return []
  const length = Math.min(100, total)
  const offset = total <= length ? 0 : hash(`${model}:${domain}`) % (total - length + 1)
  const page = await fetchJson(raidFilterUrl(where, offset, length))
  const rows = page.rows.map((row) => row.row)
  return evenlyPicked(rows, RAID_AI_PER_CELL, (row) => `${row.source_id}:${row.decoding}:${row.repetition_penalty}`)
}

async function sampleRaidHuman(domain) {
  const where = `"model"='human' AND "attack"='none' AND "domain"='${domain}'`
  const first = await fetchJson(raidFilterUrl(where, 0, 1))
  const total = first.num_rows_total ?? 0
  if (total === 0) return []
  const length = Math.min(100, total)
  const offset = total <= length ? 0 : hash(`human:${domain}`) % (total - length + 1)
  const page = await fetchJson(raidFilterUrl(where, offset, length))
  const rows = page.rows.map((row) => row.row)
  return evenlyPicked(rows, RAID_HUMAN_PER_DOMAIN, (row) => row.source_id)
}

function hc3Entry(domain, questionIndex, answerIndex, cohort, question, text) {
  const label = cohort === "ai" ? "slop" : "clean"
  return {
    id: `ext-hc3-${cohort}-${String(answerIndex + 1).padStart(3, "0")}`,
    kind: "prose",
    file: "external.md",
    lines: text.trim().split("\n"),
    labels: { "prose/ai-aggregate": label },
    lang: "en",
    register: `hc3-${domain}`,
    prose: { rhythm: true },
    provenance: `external:hc3:${domain}:${questionIndex}:${cohort}`,
    external: {
      dataset: "hc3",
      cohort,
      model: cohort === "ai" ? "chatgpt" : "human",
      domain,
      question,
      words: wordCount(text),
    },
    note: "HC3 English comparison answer; external authorship label comes from dataset metadata.",
  }
}

async function sampleHc3Domain(domain) {
  const url = `https://huggingface.co/datasets/Hello-SimpleAI/HC3/resolve/main/${domain}.jsonl`
  const res = await fetch(url, { headers: { "user-agent": "stop-ai-slop-external-validation" }, signal: AbortSignal.timeout(30000) })
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
  const lines = (await res.text()).trim().split("\n")
  const step = lines.length / HC3_QUESTIONS_PER_DOMAIN
  const out = []
  for (let i = 0; i < HC3_QUESTIONS_PER_DOMAIN; i++) {
    const lineIndex = Math.min(lines.length - 1, Math.floor((i + 0.5) * step))
    const row = JSON.parse(lines[lineIndex])
    const human = row.human_answers?.find((text) => wordCount(text) >= 30) ?? row.human_answers?.[0]
    const ai = row.chatgpt_answers?.find((text) => wordCount(text) >= 30) ?? row.chatgpt_answers?.[0]
    if (human) out.push({ domain, questionIndex: lineIndex, cohort: "human", question: row.question, text: human })
    if (ai) out.push({ domain, questionIndex: lineIndex, cohort: "ai", question: row.question, text: ai })
  }
  return out
}

const raidCells = []
for (const domain of RAID_DOMAINS) for (const model of RAID_MODELS) raidCells.push({ model, domain })
const raidAiRows = (await mapPool(raidCells, (cell) => sampleRaidCell(cell.model, cell.domain))).flat()
const raidHumanRows = (await mapPool(RAID_DOMAINS, sampleRaidHuman)).flat()
const hc3Rows = (await mapPool(HC3_FILES, sampleHc3Domain, 4)).flat()

const entries = []
raidAiRows.forEach((row, index) => entries.push(raidEntry(row, "ai", index)))
raidHumanRows.forEach((row, index) => entries.push(raidEntry(row, "human", index)))
hc3Rows.filter((row) => row.cohort === "ai").forEach((row, index) => entries.push(hc3Entry(row.domain, row.questionIndex, index, "ai", row.question, row.text)))
hc3Rows.filter((row) => row.cohort === "human").forEach((row, index) => entries.push(hc3Entry(row.domain, row.questionIndex, index, "human", row.question, row.text)))

const counts = {}
for (const en of entries) {
  const key = `${en.external.dataset}:${en.external.cohort}`
  counts[key] = (counts[key] ?? 0) + 1
}
writeFileSync(OUT_PATH, JSON.stringify(entries) + "\n")
console.log(`external-validation-corpus.json: ${entries.length} entries`)
for (const [key, count] of Object.entries(counts).sort()) console.log(`${key}: ${count}`)
