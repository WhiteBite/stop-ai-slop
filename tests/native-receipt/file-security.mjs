#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
if (process.platform !== "linux") { console.log("native receipt filesystem: Linux test skipped"); process.exit(0) }
const root = mkdtempSync(join(tmpdir(), "slop-receipt-fs-")), project = join(root, "project"), native = resolve(process.argv[2] ?? "target/release/stop-ai-slop"), scanner = resolve("skill/scripts/scan.mjs")
mkdirSync(project); writeFileSync(join(project, "a.ts"), "const value = 1\n")
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
function run(cmd, args, input) { const r = spawnSync(cmd, args, { cwd: project, input, env, encoding: "utf8", timeout: 15000 }); assert.equal(r.error, undefined, r.error?.message); assert.equal(r.signal, null); return r }
try {
  assert.equal(run(process.execPath, [scanner, "--verify", "--cmd", "true"]).status, 0)
  assert.equal(run(native, ["--check-receipt"]).status, 0)
  const receipt = join(project, ".stop-ai-slop", "receipt.json"), copy = join(root, "receipt.json"), alias = join(root, "alias")
  writeFileSync(copy, readFileSync(receipt)); mkdirSync(alias)
  const linked = join(root, "alias-link"); symlinkSync(alias, linked); writeFileSync(join(alias, "receipt.json"), readFileSync(receipt))
  assert.equal(run(native, ["--check-receipt", "--receipt", join(linked, "receipt.json")]).status, 2)
  const hard = join(root, "hard"); linkSync(join(project, "a.ts"), hard)
  assert.equal(run(native, ["--check-receipt"]).status, 0, "read-only workspace hardlinks remain supported")
  assert.equal(readFileSync(hard, "utf8"), "const value = 1\n")
  rmSync(join(project, "a.ts")); assert.equal(spawnSync("mkfifo", [join(project, "a.ts")]).status, 0)
  assert.equal(run(native, ["--check-receipt"]).status, 2)
  assert.equal(run(native, ["--stop-check-native"], JSON.stringify({ message: "all tests pass" })).status, 75)
  assert.equal(readFileSync(copy, "utf8"), readFileSync(receipt, "utf8"))
  console.log("native receipt: bounded nofollow reads, hardlink parity and fail-closed unsafe paths passed")
} finally { rmSync(root, { recursive: true, force: true }) }
