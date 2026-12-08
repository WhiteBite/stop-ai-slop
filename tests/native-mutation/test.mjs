#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, linkSync, mkdtempSync, realpathSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { generateLineMutants, MUTATION_OPS } from "../../skill/scripts/src/layers/verify/mutate.mjs"
import { fileURLToPath } from "node:url"
const nodeCli = fileURLToPath(new URL("../../skill/scripts/scan.mjs", import.meta.url))
const native = resolve(process.argv[2] ?? "target/debug/stop-ai-slop"), dir = realpathSync(mkdtempSync(join(tmpdir(), "slop-native-mutation-"))), root = join(dir, "project")
mkdirSync(root)
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", TMPDIR: dir }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
function run(args, timeout = 30000) { const out = spawnSync(native, args, { cwd: root, env, encoding: "utf8", timeout }); assert.equal(out.error, undefined, out.error?.message); assert.equal(out.signal, null); return out }
const plan = (...args) => run(["--mutation-plan", "--format", "json", "--max-mutants", "1000", ...args])
const mutate = (...args) => run(["--mutate", ...args])
try {
  const fixtures = {
    "source.js": ["// ignored ===", "import x from 'x'", "if (value === 1 && flag) return true;", "if (v !== 2 || x >= 3 || y <= 4) return false;", "const unicode = '😀' === x;", ""].join("\n"),
    "worker.py": ["# ignored ==", "def test(x):", "  return True if x == 2 else False", "  if x != 3 and x >= 2: return False", "  return x === 3", ""].join("\r\n"),
  }
  for (const [name, value] of Object.entries(fixtures)) writeFileSync(join(root, name), value)
  mkdirSync(join(root, "tests")); writeFileSync(join(root, "tests", "ignore.js"), "x === y\n")
  writeFileSync(join(root, "ignore.test.ts"), "x === y\n")
  let out = plan(); assert.equal(out.status, 0, out.stderr)
  const expected = Object.entries(fixtures).flatMap(([name, value]) => generateLineMutants(name, value).map(({ rel, lineNo, op, before, after }) => ({ rel, lineNo, op, before, after })))
  assert.deepEqual(JSON.parse(out.stdout), expected)
  assert.deepEqual(new Set(expected.map((item) => item.op)), new Set(MUTATION_OPS.map((op) => op.name)))
  writeFileSync(join(root, "escape.js"), "const text = '\x1b[31m' === value;\n")
  out = run(["--mutation-plan", "escape.js"]); assert.equal(out.status, 0); assert.doesNotMatch(out.stdout, /\x1b/); rmSync(join(root, "escape.js"))
  out = run(["--mutation-plan", "--format", "json", "--max-mutants", "2"]); assert.equal(JSON.parse(out.stdout).length, 2)
  writeFileSync(join(root, ".stop-ai-slop.yaml"), "excludePaths:\n  - worker.py\n")
  assert.ok(JSON.parse(plan().stdout).every((m) => m.rel === "source.js")); rmSync(join(root, ".stop-ai-slop.yaml"))
  writeFileSync(join(root, "worker.py"), "x\r\ny\nz\r\n"); assert.equal(plan().status, 2)
  writeFileSync(join(root, "worker.py"), fixtures["worker.py"])
  if (process.platform === "win32") { assert.equal(mutate("--test-cmd", "echo test").status, 2); console.log("native mutation: plan differential and Windows refusal passed"); rmSync(dir, { recursive: true, force: true }); process.exit(0) }
  if (process.platform !== "win32") {
    const link = join(root, "external.js"); symlinkSync(join(dir, "outside"), link); assert.equal(plan(link).status, 2); rmSync(link)
  }
  rmSync(join(root, "worker.py")); const original = "if (value === 1 && flag) return true;\n"; writeFileSync(join(root, "source.js"), original)
  mkdirSync(join(root, "node_modules")); writeFileSync(join(root, "node_modules", "never-copied"), "ignore")
  const hardlink = join(dir, "source-hardlink"); linkSync(join(root, "source.js"), hardlink)
  const cmd = "test ! -e counter && test ! -e node_modules && echo 1 > counter && grep -q '===' source.js"
  out = mutate("--test-cmd", cmd); assert.equal(out.status, 0, out.stderr); assert.match(out.stdout, /killed 1\/3 \(33%\), survived 2/); assert.match(out.stdout, /verify\/mutant-survived/)
  assert.equal(readFileSync(join(root, "source.js"), "utf8"), original); assert.equal(readFileSync(hardlink, "utf8"), original); assert.ok(!existsSync(join(root, "counter")))
  out = mutate("--test-cmd", cmd, "--strict"); assert.equal(out.status, 1)
  out = mutate("--test-cmd", cmd, "--format", "json"); assert.equal(out.status, 0); assert.equal(JSON.parse(out.stdout).diagnostics.length, 2)
  const compareCmd = "grep -q '===' source.js"
  const expectedRun = spawnSync(process.execPath, [nodeCli, "--mutate", "--test-cmd", compareCmd, "--format", "json"], { cwd: root, env, encoding: "utf8", timeout: 30000 })
  const actualRun = mutate("--test-cmd", compareCmd, "--format", "json")
  assert.equal(actualRun.status, expectedRun.status, expectedRun.stderr); assert.deepEqual(JSON.parse(actualRun.stdout), JSON.parse(expectedRun.stdout))
  writeFileSync(join(root, ".stop-ai-slop.yaml"), "harnessRules:\n  verify/mutant-survived: off\n")
  out = mutate("--test-cmd", cmd, "--strict"); assert.equal(out.status, 0); rmSync(join(root, ".stop-ai-slop.yaml"))
  assert.equal(mutate("--test-cmd", "exit 9").status, 2)
  out = mutate("--test-cmd", "sleep 2", "--mutation-timeout-ms", "100"); assert.equal(out.status, 2); assert.match(out.stderr, /baseline.*timed out/)
  out = mutate("--test-cmd", "if grep -q '!==' source.js; then sleep 2; fi", "--mutation-timeout-ms", "100"); assert.equal(out.status, 2); assert.match(out.stderr, /timed out/)
  out = mutate("--test-cmd", "if grep -q '!==' source.js; then kill -9 $$; fi"); assert.equal(out.status, 2); assert.match(out.stderr, /signal/)
  writeFileSync(join(root, "not-executable"), "#!/bin/sh\nexit 0\n", { mode: 0o644 })
  for (const [command, code] of [["./missing-command", 127], ["./not-executable", 126]]) {
    out = mutate("--test-cmd", `if grep -q '!==' source.js; then ${command}; fi`)
    assert.equal(out.status, 2, out.stderr); assert.match(out.stderr, new RegExp(`exit ${code}`)); assert.doesNotMatch(out.stdout, /killed/)
    out = mutate("--test-cmd", `if grep -q '!==' source.js; then exit ${code}; fi`, "--format", "json")
    assert.equal(out.status, 2, out.stderr); assert.match(out.stderr, new RegExp(`exit ${code}`)); assert.equal(out.stdout.trim(), "")
  }
  rmSync(join(root, "not-executable"))
  for (const code of [128, 129, 137, 143, 255]) {
    out = mutate("--test-cmd", `if grep -q '!==' source.js; then exit ${code}; fi`, "--format", "json")
    assert.equal(out.status, 2, out.stderr); assert.match(out.stderr, new RegExp(`exit ${code}`)); assert.equal(out.stdout.trim(), "")
  }
  out = mutate("--test-cmd", "if grep -q '!==' source.js; then sh -c 'kill -TERM $$'; result=$?; exit \"$result\"; fi")
  assert.equal(out.status, 2); assert.match(out.stderr, /ambiguous shell exit 143/); assert.equal(out.stdout.trim(), "")
  out = mutate("--test-cmd", "if grep -q '!==' source.js; then exit 125; fi")
  assert.equal(out.status, 0, out.stderr); assert.match(out.stdout, /killed 1\/3/)
  for (const code of [127, 143]) {
    out = mutate("--test-cmd", `if grep -q '!==' source.js; then exit 1; elif grep -q 'return false' source.js; then exit ${code}; fi`)
    assert.equal(out.status, 2); assert.match(out.stderr, new RegExp(`return-true:.*exit ${code}`)); assert.equal(out.stdout.trim(), "")
  }
  writeFileSync(join(root, "big.dat"), Buffer.alloc(4 * 1024 * 1024 + 1))
  assert.equal(mutate("--test-cmd", cmd).status, 2); rmSync(join(root, "big.dat"))
  const bad = join(root, "unsafe-link"); symlinkSync(join(dir, "outside"), bad)
  assert.equal(mutate("--test-cmd", cmd).status, 2); rmSync(bad)
  for (const args of [["--mutate"], ["--mutate", "--test-cmd", cmd, "--fix"], ["--mutation-plan", "--test-cmd", cmd], ["--mutate", "--test-cmd", cmd, "--max-mutants", "0"], ["--mutation-plan", "--verify", "--cmd", "echo ok"]]) assert.equal(run(args).status, 2, args.join(" "))
  assert.equal(readFileSync(join(root, "source.js"), "utf8"), original)
  assert.ok(!existsSync(join(root, "counter")))
  assert.ok(!readdirSync(dir).some((name) => name.startsWith("slop-mutation-")), "temporary workspaces must be cleaned up")
  writeFileSync(join(root, "source.js"), "const x = 1;\n")
  out = mutate("--test-cmd", "exit 0"); assert.equal(out.status, 2); assert.match(out.stderr, /not measured/)
  assert.equal(spawnSync("git", ["init", "-q"], { cwd: root, env, encoding: "utf8" }).status, 0)
  writeFileSync(join(root, ".gitignore"), "ignored.js\n")
  writeFileSync(join(root, "source.js"), "x === y\n")
  writeFileSync(join(root, "tracked.js"), "return true\n")
  writeFileSync(join(root, "ignored.js"), "x !== y\n")
  assert.equal(spawnSync("git", ["add", ".gitignore", "source.js", "tracked.js"], { cwd: root, env, encoding: "utf8" }).status, 0)
  out = plan(); assert.equal(out.status, 0, out.stderr)
  assert.deepEqual(JSON.parse(out.stdout).map((item) => item.rel), ["source.js", "tracked.js"])
  writeFileSync(join(root, "source.js"), "const x = a === b;\n")
  const victim = spawnSync(native, ["--mutate", "--test-cmd", "sleep 15", "source.js"], { cwd: root, env, encoding: "utf8", timeout: 4000, killSignal: "SIGKILL" })
  assert.equal(victim.signal, "SIGKILL")
  const leftovers = readdirSync(dir).filter((name) => name.startsWith("slop-mutation-"))
  assert.equal(leftovers.length, 1, "SIGKILL must leave exactly one orphaned workspace")
  const orphanDir = join(dir, leftovers[0])
  assert.equal(readFileSync(join(orphanDir, "owner"), "utf8").trim(), String(victim.pid))
  out = mutate("--test-cmd", "exit 0")
  assert.equal(out.status, 0, out.stderr)
  assert.ok(!existsSync(orphanDir), "the next run must sweep the dead-owner workspace")
  writeFileSync(join(root, "source.js"), "x === y\n")
  out = mutate("--test-cmd", "test ! -e .git"); assert.equal(out.status, 0, out.stderr)
  console.log(`native mutation: ${expected.length} Node candidate comparisons, isolated execution, timeouts and safety passed`)
} finally { rmSync(dir, { recursive: true, force: true }) }
