#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../..", import.meta.url)), script = join(root, "skill/scripts/rust/package-native.mjs")
const binary = resolve(process.argv[2] ?? "target/release/stop-ai-slop")
const target = `${process.platform}-${process.arch}`
if (!["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64", "win32-x64", "win32-arm64"].includes(target)) throw new Error(`unsupported test target ${target}`)
const dir = mkdtempSync(join(tmpdir(), "slop-native-package-")), artifact = join(dir, "artifact")
function run(...args) { return spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8" }) }
try {
  const staged = run("stage", binary, target, artifact); assert.equal(staged.status, 0, staged.stderr)
  const verified = run("verify", artifact); assert.equal(verified.status, 0, verified.stderr)
  const m = JSON.parse(readFileSync(join(artifact, "manifest.json"), "utf8")), stagedBinary = join(artifact, m.file)
  assert.equal(m.target, target); assert.equal(m.version, JSON.parse(readFileSync(join(root, "skill/version.json"), "utf8")).version)
  const executed = spawnSync(stagedBinary, ["--version"], { encoding: "utf8" })
  assert.equal(executed.status, 0, executed.stderr); assert.equal(executed.stdout.trim(), m.version)
  assert.notEqual(run("stage", binary, target, artifact).status, 0, "must not overwrite existing artifact")
  assert.notEqual(run("stage", binary, "not-a-target", join(dir, "invalid")).status, 0)
  const opposite = target.endsWith("x64") ? target.replace("x64", "arm64") : target.replace("arm64", "x64")
  assert.notEqual(run("stage", binary, opposite, join(dir, "wrong-arch")).status, 0)
  const original = readFileSync(stagedBinary), changed = Buffer.from(original); changed[changed.length - 1] ^= 1
  writeFileSync(stagedBinary, changed); assert.notEqual(run("verify", artifact).status, 0, "binary tamper")
  writeFileSync(stagedBinary, original)
  const info = join(artifact, "manifest.json"), manifest = readFileSync(info, "utf8")
  writeFileSync(info, JSON.stringify({ ...m, file: "../other" })); assert.notEqual(run("verify", artifact).status, 0, "manifest path")
  writeFileSync(info, JSON.stringify({ ...m, version: "99.0.0" })); assert.notEqual(run("verify", artifact).status, 0, "manifest version")
  writeFileSync(info, manifest); writeFileSync(join(artifact, "extra"), "x"); assert.notEqual(run("verify", artifact).status, 0, "extra file")
  rmSync(join(artifact, "extra")); assert.equal(run("verify", artifact).status, 0)
  const fake = join(dir, "fake"); writeFileSync(fake, Buffer.alloc(100)); assert.notEqual(run("stage", fake, target, join(dir, "bad")).status, 0, "binary header")
  if (process.platform !== "win32") {
    const link = join(dir, "symlink"); symlinkSync(binary, link)
    assert.notEqual(run("stage", link, target, join(dir, "linked")).status, 0, "source symlink")
    const old = join(dir, "old"); copyFileSync(stagedBinary, old); rmSync(stagedBinary); symlinkSync(old, stagedBinary)
    assert.notEqual(run("verify", artifact).status, 0, "artifact symlink")
  }
  console.log(`native package: ${target} stage, execution, verify and tamper checks passed`)
} finally { rmSync(dir, { recursive: true, force: true }) }
