#!/usr/bin/env node
import { existsSync, realpathSync } from "node:fs"
import { readAuxText, writeAuxText } from "./src/ops/file-state/aux-text.mjs"
import { parseUnambiguousJson } from "./src/gate/json.mjs"
import { RULE_BY_ID } from "./src/rules.mjs"
import { profileFor } from "./src/profiles.mjs"
import { resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { detbenchEntryFromFileFinding, detbenchLogPath, entryFires, mineAuditLog, normalizeDetBench } from "./src/ops/detbench.mjs"

const CORPUS_PATH = fileURLToPath(new URL("../../detbench-corpus.json", import.meta.url))

const serialize = (corpus) => JSON.stringify(corpus, null, 2) + "\n"

function reportDelta(current, next) {
  const a = current.split("\n")
  const b = next.split("\n")
  const total = Math.max(a.length, b.length)
  let shown = 0
  for (let i = 0; i < total && shown < 20; i++) {
    if (a[i] !== b[i]) {
      console.error(`line ${i + 1}:`)
      console.error(`  - ${a[i] ?? ""}`)
      console.error(`  + ${b[i] ?? ""}`)
      shown++
    }
  }
  if (total - shown > 0 && a.length !== b.length) console.error(`… ${Math.abs(a.length - b.length)} line(s) difference in length`)
}

function readCommitted() {
  const input = readAuxText(CORPUS_PATH, "detbench corpus")
  if (input === null) return null
  const parsed = parseUnambiguousJson(input.text)
  if (!Array.isArray(parsed) || parsed.length > 20000 || parsed.some((entry) =>
    entry === null || typeof entry !== "object" || Array.isArray(entry) ||
    typeof entry.file !== "string" || !profileFor(entry.file) ||
    typeof entry.rule !== "string" || !RULE_BY_ID.has(entry.rule) ||
    !Array.isArray(entry.lines) || entry.lines.some((line) => typeof line !== "string"))) {
    throw new Error("invalid detbench corpus")
  }
  return { input, parsed }
}

function main(argv) {
  const mode = argv[0]
  if (mode === "--write") {
    const committed = readCommitted()
    const logPath = detbenchLogPath()
    if (!existsSync(logPath)) {
      console.error(`detbench: аудит-лог не найден: ${logPath}`)
      return 2
    }
    const findings = mineAuditLog(logPath)
    const dropped = []
    const kept = []
    for (const e of findings.map(detbenchEntryFromFileFinding)) {
      if (entryFires(e)) kept.push(e)
      else dropped.push(e)
    }
    const corpus = normalizeDetBench(kept)
    writeAuxText(CORPUS_PATH, committed?.input ?? null, serialize(corpus), "detbench corpus", 0o666)
    const perRule = {}
    for (const e of corpus) perRule[e.rule] = (perRule[e.rule] ?? 0) + 1
    console.log(`detbench: written ${CORPUS_PATH} (${corpus.length} entries: ${Object.entries(perRule).map(([r, n]) => `${r} ${n}`).join(", ") || "—"})`)
    const dropCounts = {}
    for (const e of dropped) dropCounts[e.rule] = (dropCounts[e.rule] ?? 0) + 1
    for (const [rule, n] of Object.entries(dropCounts)) console.log(`detbench: dropped (не стреляет при реконструкции) ${rule}: ${n}`)
    return 0
  }
  if (mode === "--normalize") {
    const committed = readCommitted()
    if (committed === null) {
      console.error(`detbench: ${CORPUS_PATH} отсутствует или не массив`)
      return 2
    }
    writeAuxText(CORPUS_PATH, committed.input, serialize(normalizeDetBench(committed.parsed)), "detbench corpus", 0o666)
    console.log(`detbench: normalized ${CORPUS_PATH}`)
    return 0
  }
  if (mode === "--check") {
    const committed = readCommitted()
    if (committed === null) {
      console.error(`detbench: ${CORPUS_PATH} отсутствует или не массив`)
      return 1
    }
    const firing = committed.parsed.filter(entryFires)
    const next = serialize(normalizeDetBench(firing))
    const current = committed.input.text
    if (current === next) {
      console.log("detbench: in sync")
      return 0
    }
    const lost = committed.parsed.length - firing.length
    console.error(`detbench: out of sync${lost > 0 ? ` — ${lost} записей перестали стрелять (recall-регрессия)` : " — порядок/форма дрейфнули"}`)
    reportDelta(current, next)
    return 1
  }
  console.error("usage: gen-detbench.mjs (--write | --check | --normalize)")
  return 2
}

const isMain = (() => {
  try {
    return process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    try {
      return process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href
    } catch {
      return false
    }
  }
})()
if (isMain) {
  try { process.exitCode = main(process.argv.slice(2)) }
  catch (error) { console.error(`detbench: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 2 }
}
