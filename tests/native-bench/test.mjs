#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
const script = fileURLToPath(new URL("../../skill/scripts/rust/bench-native.mjs", import.meta.url))
const binary = resolve(process.argv[2] ?? "target/release/stop-ai-slop")
function run(...args) { return spawnSync(process.execPath, [script, "--binary", binary, ...args], { encoding: "utf8", timeout: 120000 }) }
const out = run("--files", "12", "--rounds", "2", "--warmup", "0")
assert.equal(out.status, 0, out.stderr)
const report = JSON.parse(out.stdout)
assert.equal(report.schema, 1); assert.equal(report.workload.files, 12); assert.equal(report.workload.rounds, 2)
const expected = ["node-version", "native-version", "node-pre-tool", ...(process.platform === "win32" ? [] : ["native-pre-tool", "native-launcher-pre-tool"]), "node-scan", "native-scan"]
assert.deepEqual(report.results.map((r) => r.name), expected)
for (const item of report.results) {
  assert.equal(item.samples_ms.length, 2)
  assert.ok(item.samples_ms.every((n) => Number.isFinite(n) && n >= 0))
  assert.ok(item.p50_ms <= item.p95_ms)
}
for (const args of [["--files", "0"], ["--rounds", "-1"], ["--warmup", "21"], ["--bogus", "1"], ["--files"]]) assert.equal(run(...args).status, 2)
if (process.platform !== "win32") {
  const dir = mkdtempSync(join(tmpdir(), "slop-perf-fallback-test-"))
  try {
    const fake = join(dir, "fake-native")
    writeFileSync(fake, '#!/bin/sh\nif [ "$1" = "--pre-tool-native-framed" ]; then exit 1; fi\nexec "$SLOP_TEST_NATIVE" "$@"\n', { mode: 0o755 })
    const failure = spawnSync(process.execPath, [script, "--binary", fake, "--files", "1", "--rounds", "1", "--warmup", "0"], { encoding: "utf8", timeout: 120000, env: { ...process.env, SLOP_TEST_NATIVE: binary } })
    assert.equal(failure.status, 2); assert.match(failure.stderr, /native invalid frame|Node fallback/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
console.log("native benchmark: fresh-process measurements, fallback detection, JSON report and limits passed")
