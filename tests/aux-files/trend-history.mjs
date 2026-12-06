#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { appendTrendEntry, readTrendHistory } from "../../skill/scripts/src/ops/trend.mjs"

const dir = mkdtempSync(join(tmpdir(), "slop-trend-")), path = join(dir, "trend.jsonl"), cli = resolve("skill/scripts/scan.mjs")
const row = { version: 1, timestamp: "2026-01-01T00:00:00.000Z", sha: "abc", branch: "main", slop: 0, integrity: 1, arch: 2, clones: 3, cloneDensityPct: 4.2, drift: 5, totalSloc: 6 }
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
const run = (...args) => spawnSync(process.execPath, [cli, "--trend", "--trend-file", path, ...args], { cwd: dir, env, encoding: "utf8", timeout: 30000 })
try {
  writeFileSync(path, JSON.stringify(row))
  appendTrendEntry(dir, {}, path)
  assert.equal(readTrendHistory(path).length, 2, "unterminated final line must not merge with append")
  for (const bad of ["not-json", "{", JSON.stringify({ ...row, slop: "0" }), JSON.stringify({ ...row, slop: -1 }), JSON.stringify({ ...row, slop: 9007199254740992 }), JSON.stringify({ ...row, version: 2 }), JSON.stringify({ ...row, cloneDensityPct: null }), JSON.stringify({ ...row, sha: "x".repeat(1025) }), JSON.stringify({ ...row, extra: "x".repeat(65536) }), JSON.stringify(row).replace('"slop":0', '"slop":0,"slop":1')]) {
    const original = bad + "\n"; writeFileSync(path, original)
    assert.equal(run().status, 2, bad.slice(0, 80)); assert.equal(run("--record").status, 2)
    assert.equal(readFileSync(path, "utf8"), original, "invalid history must be preserved")
  }
  writeFileSync(path, (JSON.stringify(row) + "\n").repeat(10001))
  assert.equal(run().status, 2); assert.throws(() => appendTrendEntry(dir, {}, path), /entry limits/)
  const escape = String.fromCodePoint(27), bidi = String.fromCodePoint(0x202e)
  const hostile = { ...row, sha: `x${escape}[31m|evil${bidi}\nmore` }
  writeFileSync(path, JSON.stringify(hostile) + "\n" + JSON.stringify(row) + "\n")
  const text = run(); assert.equal(text.status, 0, text.stderr); assert.ok(!text.stdout.includes(escape)); assert.ok(!text.stdout.includes(bidi)); assert.doesNotMatch(text.stdout, /\|evil/)
  const json = run("--format", "json"); assert.equal(json.status, 0, json.stderr); assert.equal(JSON.parse(json.stdout).entries[0].sha, hostile.sha)
  console.log("trend history: strict bounded entries, no partial append, safe text and JSON output")
} finally { rmSync(dir, { recursive: true, force: true }) }
