#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const native = resolve(process.argv[2] ?? "target/release/stop-ai-slop")
const cases = JSON.parse(readFileSync(new URL("cases.json", import.meta.url), "utf8"))
assert.ok(Array.isArray(cases) && cases.length > 0)
const dir = mkdtempSync(join(tmpdir(), "slop-native-quality-"))
const corpus = join(dir, "corpus.json"), stats = new Map(), ids = new Set(), failures = []
const env = { ...process.env, STOP_AI_SLOP_DETBENCH: corpus, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of Object.keys(env)) {
  if ((key.startsWith("STOP_AI_SLOP_") && !["STOP_AI_SLOP_DETBENCH", "STOP_AI_SLOP_LANG"].includes(key)) || ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"].includes(key)) delete env[key]
}
try {
  for (const item of cases) {
    assert.equal(typeof item.id, "string"); assert.ok(!ids.has(item.id)); ids.add(item.id)
    assert.equal(typeof item.positive, "boolean"); assert.equal(typeof item.rule, "string"); assert.equal(typeof item.file, "string")
    assert.ok(Array.isArray(item.lines) && item.lines.length > 0 && item.lines.every((line) => typeof line === "string"))
    writeFileSync(corpus, JSON.stringify([item]))
    const run = spawnSync(native, ["--detbench"], { cwd: dir, env, encoding: "utf8", timeout: 30000 })
    assert.equal(run.error, undefined, `${item.id}: ${run.error?.message}`)
    assert.equal(run.signal, null, item.id)
    assert.ok([0, 1].includes(run.status), `${item.id}: exit ${run.status}; ${run.stderr}`)
    assert.match(run.stdout, run.status === 0 ? /1\/1 cases passed/ : /0\/1 cases passed/, item.id)
    const hit = run.status === 0
    const stat = stats.get(item.rule) ?? { tp: 0, fn: 0, fp: 0, tn: 0 }
    stat[item.positive ? (hit ? "tp" : "fn") : (hit ? "fp" : "tn")]++
    stats.set(item.rule, stat)
    if (hit !== item.positive) failures.push(`${item.id}: expected ${item.positive ? "hit" : "silence"}`)
  }
  for (const [rule, stat] of stats) {
    assert.ok(stat.tp + stat.fn > 0 && stat.fp + stat.tn > 0, `${rule} requires both labels`)
    console.log(`${rule}: TP=${stat.tp} FN=${stat.fn} FP=${stat.fp} TN=${stat.tn}`)
  }
  assert.deepEqual(failures, [])
  console.log(`native detection quality: ${cases.length} synthetic labeled cases; selected-rule assertions only`)
} finally { rmSync(dir, { recursive: true, force: true }) }
