#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { entryFires } from "../../skill/scripts/src/ops/detbench.mjs"

const cases = JSON.parse(readFileSync(new URL("cases.json", import.meta.url), "utf8"))
const cli = fileURLToPath(new URL("../../skill/scripts/scan.mjs", import.meta.url))
const ids = new Set(), counts = new Map(), failures = []
assert.ok(Array.isArray(cases) && cases.length > 0)
for (const item of cases) {
  assert.equal(typeof item.id, "string"); assert.ok(!ids.has(item.id), `duplicate id: ${item.id}`); ids.add(item.id)
  assert.equal(typeof item.positive, "boolean")
  assert.equal(typeof item.file, "string"); assert.equal(typeof item.rule, "string")
  assert.ok(Array.isArray(item.lines) && item.lines.length && item.lines.every((line) => typeof line === "string"))
  const hit = entryFires(item)
  const stat = counts.get(item.rule) ?? { tp: 0, fn: 0, fp: 0, tn: 0 }
  stat[item.positive ? (hit ? "tp" : "fn") : (hit ? "fp" : "tn")]++
  counts.set(item.rule, stat)
  if (hit !== item.positive) failures.push(`${item.id}: expected ${item.positive ? "hit" : "silence"}, got ${hit ? "hit" : "silence"}`)
}
for (const [rule, stat] of counts) {
  assert.ok(stat.tp + stat.fn > 0 && stat.fp + stat.tn > 0, `${rule} requires both labels`)
  console.log(`${rule}: TP=${stat.tp} FN=${stat.fn} FP=${stat.fp} TN=${stat.tn}`)
}
const dir = mkdtempSync(join(tmpdir(), "slop-quality-"))
try {
  const path = join(dir, "cases.json")
  const env = { ...process.env, STOP_AI_SLOP_DETBENCH: path, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
  for (const key of Object.keys(env)) {
    if ((key.startsWith("STOP_AI_SLOP_") && !["STOP_AI_SLOP_DETBENCH", "STOP_AI_SLOP_LANG"].includes(key)) || ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "NODE_OPTIONS", "NODE_PATH"].includes(key)) delete env[key]
  }
  const run = (items) => {
    writeFileSync(path, JSON.stringify(items))
    return spawnSync(process.execPath, [cli, "--detbench"], { cwd: dir, env, encoding: "utf8", timeout: 30000 })
  }
  const positives = cases.filter((item) => item.positive), negatives = cases.filter((item) => !item.positive)
  const good = run(positives)
  assert.equal(good.status, 0, good.stderr)
  assert.match(good.stdout, new RegExp(`recall ${positives.length}/${positives.length}`))
  const expectedMisses = run(negatives)
  assert.equal(expectedMisses.status, 1, expectedMisses.stderr)
  assert.match(expectedMisses.stdout, new RegExp(`recall 0/${negatives.length}`))
} finally { rmSync(dir, { recursive: true, force: true }) }
assert.deepEqual(failures, [])
console.log(`detection quality: ${cases.length} synthetic labeled cases; selected-rule assertions only`)
