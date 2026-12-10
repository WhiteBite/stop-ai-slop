#!/usr/bin/env node
// The direct native executable must never silently accept Node-only modes.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { KNOWN_FLAGS } from "../../skill/scripts/src/runtime/cli.mjs"

// Classification is about dispatch, not semantic equivalence of implementations.
// Buckets mirror docs/NATIVE_MODE_MATRIX.md.
const accepted = `--explain --policy --strict --annotations --fix-suggestions --staged --diff --fix --dry-run --baseline-write --baseline-prune --force --merge --reset --detbench --stdin-path --mcp --format --lang --version --arch --integrity --drift --clones --harness --ui --before --kept --verify --cmd --verify-timeout-ms --check-receipt --receipt --max-age --mutate --test-cmd --max-mutants --mutation-timeout-ms --prose --rhythm --pr-body --commit-msg --input --hotspots --near-clones --terse --max-file-lines --max-dir-entries --max-function-lines --arch-engine --layers --clone-min-lines`.split(" ")
const refused = `--self-test --doctor --install --install-hooks --install-rules --bench --bench-write --audit --pre-tool --help --render --cdp --stop-check --no-receipt-required --epistemic --cache --report-unused-ignores --allow-local-paths --ecosystem --hook-failure --import --path-base --uninstall --uninstall-hooks --uninstall-rules`.split(" ")
assert.equal(new Set([...accepted, ...refused]).size, accepted.length + refused.length, "duplicate flag classification")
assert.deepEqual([...accepted, ...refused].sort(), [...KNOWN_FLAGS].sort(), "new Node flags require an explicit native disposition")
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
  for (const flag of refused) for (const prefix of [[], ["--version"]]) {
    const out = run(bin, [...prefix, flag], { PATH: join(dir, "no-programs") })
    assert.equal(out.status, 2, `${flag}: ${out.stdout} ${out.stderr}`)
    assert.equal(out.stdout, "", flag)
    assert.ok(out.stderr.includes(`unsupported native option: ${flag}`), `${flag}: ${out.stderr}`)
  }
  for (const args of [["-h"], ["--render=https://example.invalid"], ["--ui", "--render", "https://example.invalid"], ["--ui", "--cdp", "ws://example.invalid"], ["--report-unused-ignores", "."]]) {
    const out = run(bin, args, { PATH: join(dir, "no-programs") })
    assert.equal(out.status, 2, args.join(" ")); assert.equal(out.stdout, ""); assert.match(out.stderr, /unsupported native option/)
  }
  assert.deepEqual(readdirSync(dir), ["sentinel.txt"]); assert.equal(readFileSync(join(dir, "sentinel.txt"), "utf8"), "unchanged\n")
  const version = run(bin, ["-V"])
  assert.equal(version.status, 0, version.stderr); assert.match(version.stdout, /^\d+\.\d+\.\d+/)
  const arch = run(bin, ["--arch", "--arch-engine", "auto"])
  assert.equal(arch.status, 2); assert.match(arch.stderr, /unsupported arch engine/)
  const help = run(process.execPath, [cli, "--help"]); assert.equal(help.status, 0); assert.match(help.stdout, /--verify/)
  writeFileSync(join(dir, "stale.ts"), "// stop-ai-slop-ignore-next-line vend/step-numbered\nexport const x = 1\n")
  const unused = run(process.execPath, [cli, "--report-unused-ignores", ".", "--format", "agent", "--strict"])
  assert.equal(unused.status, 1, unused.stderr); assert.match(unused.stdout, /integrity\/unused-ignore/)
  console.log(`native triage: ${refused.length} Node-only/validation-only flags refused without execution; ${accepted.length} accepted flags inventoried; Node help and unused-ignore reporting exercised`)
} finally { rmSync(dir, { recursive: true, force: true }) }
