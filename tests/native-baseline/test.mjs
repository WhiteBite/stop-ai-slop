#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { linkSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
const root = fileURLToPath(new URL("../..", import.meta.url)), native = resolve(process.argv[2] ?? "target/debug/stop-ai-slop")
const scanner = join(root, "skill/scripts/scan.mjs"), dir = mkdtempSync(join(tmpdir(), "slop-native-baseline-"))
const rustDir = join(dir, "rust"), nodeDir = join(dir, "node"); mkdirSync(rustDir); mkdirSync(nodeDir)
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
function run(cmd, args, cwd, extra = {}) {
  const out = spawnSync(cmd, args, { cwd, env: { ...env, ...extra }, encoding: "utf8", timeout: 30000 })
  assert.equal(out.error, undefined, out.error?.message); assert.equal(out.signal, null)
  return { status: out.status, stdout: out.stdout, stderr: out.stderr }
}
function compare(mode) {
  const actual = run(native, [mode], rustDir), expected = run(process.execPath, [scanner, mode], nodeDir)
  assert.deepEqual(actual, expected)
  assert.equal(readFileSync(join(rustDir, "stop-ai-slop.baseline.txt"), "utf8"), readFileSync(join(nodeDir, "stop-ai-slop.baseline.txt"), "utf8"))
}
const file = (cwd) => join(cwd, "stop-ai-slop.baseline.txt")
try {
  const initial = "const x = 1\n// alpha beta\n// gamma delta\nconst y = 2\n"
  for (const cwd of [rustDir, nodeDir]) { writeFileSync(join(cwd, "a.ts"), initial); writeFileSync(join(cwd, "b.ts"), initial.replace("alpha beta", "different words")) }
  compare("--baseline-write")
  assert.match(readFileSync(file(rustDir), "utf8"), /^# slop-gate baseline v2:/)
  assert.equal(run(native, ["scan"], rustDir).status, 0)
  for (const cwd of [rustDir, nodeDir]) { writeFileSync(join(cwd, "a.ts"), "const x = 1\n"); writeFileSync(file(cwd), readFileSync(file(cwd), "utf8") + "dead.ts:4\nfp:deadbeef\n") }
  compare("--baseline-prune")
  assert.doesNotMatch(readFileSync(file(rustDir), "utf8"), /deadbeef/)
  for (const cwd of [rustDir, nodeDir]) writeFileSync(file(cwd), "# legacy\nb.ts:2\na.ts:2\nmissing.ts:5\n")
  compare("--baseline-prune")
  assert.match(readFileSync(file(rustDir), "utf8"), /b.ts:2/)
  const before = readFileSync(file(rustDir))
  for (const flags of [["--baseline-write", "a.ts"], ["--baseline-write", "--staged"], ["--staged", "--baseline-write"], ["--baseline-prune", "--baseline-write"], ["--baseline-write", "--harness"]]) {
    const out = run(native, flags, rustDir); assert.equal(out.status, 2, flags.join(" ")); assert.deepEqual(readFileSync(file(rustDir)), before)
  }
  writeFileSync(join(rustDir, ".stop-ai-slop.yaml"), "unsupportedOption: true\n")
  assert.equal(run(native, ["--baseline-write"], rustDir).status, 2); assert.deepEqual(readFileSync(file(rustDir)), before)
  rmSync(join(rustDir, ".stop-ai-slop.yaml"))
  if (process.platform !== "win32") {
    const gitInit = spawnSync("git", ["init", "-q"], { cwd: rustDir, env, encoding: "utf8" })
    assert.equal(gitInit.status, 0, gitInit.stderr)
    const fake = join(dir, "fake-bin"); mkdirSync(fake)
    writeFileSync(join(fake, "git"), "#!/bin/sh\nexit 1\n", { mode: 0o755 })
    assert.equal(run(native, ["--baseline-write"], rustDir, { PATH: fake }).status, 2)
    assert.deepEqual(readFileSync(file(rustDir)), before)
    rmSync(join(rustDir, ".git"), { recursive: true })
  }
  writeFileSync(file(rustDir), Buffer.from([0xff]))
  assert.equal(run(native, ["--baseline-write"], rustDir).status, 2); assert.deepEqual(readFileSync(file(rustDir)), Buffer.from([0xff]))
  rmSync(file(rustDir)); mkdirSync(file(rustDir))
  assert.equal(run(native, ["--baseline-write"], rustDir).status, 2)
  rmSync(file(rustDir), { recursive: true })
  if (process.platform !== "win32") {
    const target = join(dir, "protected"), hard = join(dir, "hard")
    writeFileSync(target, "preserve\n"); symlinkSync(target, file(rustDir))
    assert.equal(run(native, ["--baseline-write"], rustDir).status, 2); assert.equal(readFileSync(target, "utf8"), "preserve\n")
    rmSync(file(rustDir)); linkSync(target, file(rustDir)); linkSync(target, hard)
    assert.equal(run(native, ["--baseline-write"], rustDir).status, 2); assert.equal(readFileSync(target, "utf8"), "preserve\n")
  }
  assert.ok(!readdirSync(rustDir).some((name) => name.startsWith(".stop-ai-slop-write.")))
  console.log("native baseline: write, fingerprint/legacy prune, masking and safety cases passed")
} finally { rmSync(dir, { recursive: true, force: true }) }
