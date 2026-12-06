#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { entryFires } from "../../skill/scripts/src/ops/detbench.mjs"
import { profileFor } from "../../skill/scripts/src/profiles.mjs"
import { RULE_BY_ID } from "../../skill/scripts/src/rules.mjs"

const cases = JSON.parse(readFileSync(new URL("challenge.json", import.meta.url), "utf8"))
const native = process.argv[2] ? resolve(process.argv[2]) : null
const dir = realpathSync(mkdtempSync(join(tmpdir(), "slop-quality-challenge-"))), corpus = join(dir, "corpus.json")
const env = { ...process.env, STOP_AI_SLOP_DETBENCH: corpus, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of Object.keys(env)) {
  if ((key.startsWith("STOP_AI_SLOP_") && !["STOP_AI_SLOP_DETBENCH", "STOP_AI_SLOP_LANG"].includes(key)) || ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "NODE_OPTIONS", "NODE_PATH"].includes(key)) delete env[key]
}
try {
  assert.ok(Array.isArray(cases) && cases.length > 0)
  const ids = new Set(), stats = new Map(), parity = []
  for (const item of cases) {
    assert.equal(typeof item.id, "string"); assert.ok(item.id && !ids.has(item.id)); ids.add(item.id)
    assert.equal(typeof item.rule, "string"); assert.equal(typeof item.file, "string"); assert.equal(typeof item.positive, "boolean")
    assert.ok(RULE_BY_ID.has(item.rule) && profileFor(item.file), `${item.id}: unknown rule or file profile`)
    assert.ok(typeof item.rationale === "string" && item.rationale.trim())
    assert.ok(Array.isArray(item.lines) && item.lines.length && item.lines.every((line) => typeof line === "string"))
    const hit = entryFires(item)
    const stat = stats.get(item.rule) ?? { tp: 0, fn: 0, fp: 0, tn: 0 }
    const classification = item.positive ? (hit ? "tp" : "fn") : (hit ? "fp" : "tn")
    stat[classification]++; stats.set(item.rule, stat)
    if (classification === "fp" || classification === "fn") console.log(`${classification.toUpperCase()} ${item.id}: ${item.rationale}`)
    if (native) {
      writeFileSync(corpus, JSON.stringify([item]))
      const result = spawnSync(native, ["--detbench"], { cwd: dir, env, encoding: "utf8", timeout: 30000 })
      assert.equal(result.error, undefined, `${item.id}: ${result.error?.message}`)
      assert.equal(result.signal, null, item.id)
      assert.ok([0, 1].includes(result.status), `${item.id}: exit ${result.status}: ${result.stderr}`)
      assert.match(result.stdout, result.status === 0 ? /1\/1 cases passed/ : /0\/1 cases passed/, item.id)
      if ((result.status === 0) !== hit) parity.push(item.id)
    }
  }
  for (const [rule, stat] of stats) {
    assert.ok(stat.tp + stat.fn > 0 && stat.fp + stat.tn > 0, `${rule}: both labels required`)
    console.log(`${rule}: TP=${stat.tp} FN=${stat.fn} FP=${stat.fp} TN=${stat.tn}`)
  }
  assert.deepEqual(parity, [], "Node/native selected-rule results differ")
  console.log(`challenge: ${cases.length} synthetic labeled cases${native ? "; native parity checked" : ""}; disagreements are reported, not accuracy gates`)
} finally { rmSync(dir, { recursive: true, force: true }) }
