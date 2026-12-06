#!/usr/bin/env node
// The direct native executable must never silently accept Node-only modes.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { KNOWN_FLAGS } from "../../skill/scripts/src/runtime/cli.mjs"

// Classification is about dispatch, not semantic equivalence of implementations.
const experimental = `--explain --policy --strict --staged --diff --fix --dry-run --baseline-write --baseline-prune --detbench --stdin-path --mcp --format --lang --version --arch --integrity --drift --clones --harness --ui --before --kept --verify --cmd --verify-timeout-ms --check-receipt --receipt --max-age --mutate --test-cmd --max-mutants --mutation-timeout-ms --prose --rhythm --pr-body --commit-msg --input --hotspots --near-clones --terse --max-file-lines --max-dir-entries --arch-engine --layers --clone-min-lines`.split(" ")
const nodeOnly = `--self-test --annotations --doctor --install --install-hooks --install-rules --fix-suggestions --bench --bench-write --audit --pre-tool --help --render --cdp --diff-test --old --new --cases --stop-check --no-receipt-required --prompt-guard --epistemic --trend --record --trend-file --cache --report-unused-ignores`.split(" ")
assert.equal(new Set([...experimental, ...nodeOnly]).size, experimental.length + nodeOnly.length, "duplicate flag classification")
assert.deepEqual([...experimental, ...nodeOnly].sort(), [...KNOWN_FLAGS].sort(), "new Node flags require an explicit native disposition")
const bin = resolve(process.argv[2] ?? "target/debug/stop-ai-slop")
const cli = resolve("skill/scripts/scan.mjs")
const dir = mkdtempSync(join(tmpdir(), "slop-native-triage-"))
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
function run(executable, args, extraEnv = {}) {
  const out = spawnSync(executable, args, { cwd: dir, env: { ...env, ...extraEnv }, input: "", encoding: "utf8", timeout: 10000 })
  assert.equal(out.error, undefined, out.error?.message); assert.equal(out.signal, null)
  return out
}
try {
  writeFileSync(join(dir, "sentinel.txt"), "unchanged\n")
  for (const flag of nodeOnly) for (const prefix of [[], ["--version"]]) {
    const out = run(bin, [...prefix, flag], { PATH: join(dir, "no-programs") })
    assert.equal(out.status, 2, `${flag}: ${out.stdout} ${out.stderr}`)
    assert.equal(out.stdout, "", flag)
    assert.ok(out.stderr.includes(`unsupported native option: ${flag}`) && out.stderr.includes("Node CLI"), `${flag}: ${out.stderr}`)
  }
  for (const args of [["-h"], ["--render=https://example.invalid"], ["--trend-file=trend.jsonl"], ["--ui", "--render", "https://example.invalid"], ["--ui", "--cdp", "ws://example.invalid"], ["--trend", "--record"], ["--diff-test", "--old", "a.mjs#f"], ["--report-unused-ignores", "."]]) {
    const out = run(bin, args, { PATH: join(dir, "no-programs") })
    assert.equal(out.status, 2, args.join(" ")); assert.equal(out.stdout, ""); assert.match(out.stderr, /Node CLI/)
  }
  assert.deepEqual(readdirSync(dir), ["sentinel.txt"]); assert.equal(readFileSync(join(dir, "sentinel.txt"), "utf8"), "unchanged\n")
  const version = run(bin, ["-V"])
  assert.equal(version.status, 0, version.stderr); assert.match(version.stdout, /^\d+\.\d+\.\d+/)
  const arch = run(bin, ["--arch", "--arch-engine", "auto"])
  assert.equal(arch.status, 2); assert.match(arch.stderr, /Node CLI/)
  const help = run(process.execPath, [cli, "--help"]); assert.equal(help.status, 0); assert.match(help.stdout, /--diff-test|--trend/)
  writeFileSync(join(dir, "old.mjs"), "export function f(x) { return x + 1 }\n")
  writeFileSync(join(dir, "new.mjs"), "export function f(x) { return x + 2 }\n")
  writeFileSync(join(dir, "cases.json"), "[[1]]\n")
  const diff = run(process.execPath, [cli, "--diff-test", "--old", "old.mjs#f", "--new", "new.mjs#f", "--cases", "cases.json"])
  assert.equal(diff.status, 1, diff.stderr); assert.match(diff.stdout, /diff-divergence/)
  writeFileSync(join(dir, "stale.ts"), "// stop-ai-slop-ignore-next-line vend/step-numbered\nexport const x = 1\n")
  const unused = run(process.execPath, [cli, "--report-unused-ignores", ".", "--format", "agent", "--strict"])
  assert.equal(unused.status, 1, unused.stderr); assert.match(unused.stdout, /integrity\/unused-ignore/)
  const history = { version: 1, timestamp: "2026-01-01T00:00:00.000Z", sha: "abc", branch: "main", slop: 0, integrity: 1, arch: 2, clones: 3, cloneDensityPct: 4.2, drift: 5, totalSloc: 6 }
  writeFileSync(join(dir, "trend.jsonl"), JSON.stringify(history) + "\n")
  const trend = run(process.execPath, [cli, "--trend", "--trend-file", "trend.jsonl", "--format", "json"])
  assert.equal(trend.status, 0, trend.stderr); assert.equal(JSON.parse(trend.stdout).entries[0].sha, "abc")
  console.log(`native triage: ${nodeOnly.length} Node-only flags refused without execution; ${experimental.length} experimental/conditional flags inventoried; Node help, diff-test, unused ignores and trend exercised`)
} finally { rmSync(dir, { recursive: true, force: true }) }
