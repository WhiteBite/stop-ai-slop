#!/usr/bin/env node
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { spawnSync } from "node:child_process"
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../..", import.meta.url)), script = join(root, "skill/scripts/rust/package-native.mjs")
const binary = resolve(process.argv[2] ?? "target/release/stop-ai-slop")
const target = `${process.platform}-${process.arch}`
if (!["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64", "win32-x64", "win32-arm64"].includes(target)) throw new Error(`unsupported test target ${target}`)
const dir = realpathSync(mkdtempSync(join(tmpdir(), "slop-native-package-"))), artifact = join(dir, "artifact")
function run(...args) { return spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8" }) }
try {
  const staged = run("stage", binary, target, artifact); assert.equal(staged.status, 0, staged.stderr)
  const verified = run("verify", artifact); assert.equal(verified.status, 0, verified.stderr)
  const m = JSON.parse(readFileSync(join(artifact, "manifest.json"), "utf8")), stagedBinary = join(artifact, m.file)
  assert.equal(m.target, target); assert.equal(m.version, JSON.parse(readFileSync(join(root, "skill/version.json"), "utf8")).version)
  const executed = spawnSync(stagedBinary, ["--version"], { encoding: "utf8" })
  assert.equal(executed.status, 0, executed.stderr); assert.equal(executed.stdout.trim(), m.version)
  const installed = join(dir, "installed")
  let result = run("install", artifact, m.sha256, installed)
  assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /installed binary:/)
  assert.equal(run("verify", installed).status, 0)
  assert.equal(spawnSync(join(installed, m.file), ["--version"], { encoding: "utf8" }).stdout.trim(), m.version)
  assert.notEqual(run("install", artifact, m.sha256, installed).status, 0, "must not overwrite installation")
  assert.notEqual(run("install", artifact, "0".repeat(64), join(dir, "wrong-digest")).status, 0)
  if (process.platform !== "win32") {
    const launcher = spawnSync(process.execPath, [join(root, "tests/native-hook/launcher.mjs"), join(installed, m.file)], { cwd: root, encoding: "utf8", timeout: 120000 })
    assert.equal(launcher.status, 0, launcher.stderr || launcher.stdout)
  }
  assert.notEqual(run("install", artifact, "NOT-A-DIGEST", join(dir, "invalid-digest")).status, 0)
  assert.notEqual(run("install", artifact, m.sha256, join(artifact, "nested")).status, 0)
  assert.notEqual(run("stage", binary, target, artifact).status, 0, "must not overwrite existing artifact")
  assert.notEqual(run("stage", binary, "not-a-target", join(dir, "invalid")).status, 0)
  const opposite = target.endsWith("x64") ? target.replace("x64", "arm64") : target.replace("arm64", "x64")
  assert.notEqual(run("stage", binary, opposite, join(dir, "wrong-arch")).status, 0)
  const original = readFileSync(stagedBinary), changed = Buffer.from(original); changed[changed.length - 1] ^= 1
  writeFileSync(stagedBinary, changed); assert.notEqual(run("verify", artifact).status, 0, "binary tamper")
  const forgedDigest = createHash("sha256").update(changed).digest("hex")
  writeFileSync(join(artifact, "manifest.json"), JSON.stringify({ ...m, sha256: forgedDigest }))
  assert.equal(run("verify", artifact).status, 0, "unkeyed manifest can be forged")
  assert.notEqual(run("install", artifact, m.sha256, join(dir, "forged")).status, 0, "trusted digest rejects replaced binary and manifest")
  writeFileSync(stagedBinary, original)
  const info = join(artifact, "manifest.json"), manifest = JSON.stringify(m, null, 2) + "\n"
  writeFileSync(info, manifest)
  writeFileSync(info, JSON.stringify({ ...m, file: "../other" })); assert.notEqual(run("verify", artifact).status, 0, "manifest path")
  writeFileSync(info, JSON.stringify({ ...m, version: "99.0.0" })); assert.notEqual(run("verify", artifact).status, 0, "manifest version")
  writeFileSync(info, manifest); writeFileSync(join(artifact, "extra"), "x"); assert.notEqual(run("verify", artifact).status, 0, "extra file")
  rmSync(join(artifact, "extra")); assert.equal(run("verify", artifact).status, 0)
  const fake = join(dir, "fake"); writeFileSync(fake, Buffer.alloc(100)); assert.notEqual(run("stage", fake, target, join(dir, "bad")).status, 0, "binary header")
  if (process.platform !== "win32") {
    const parent = join(dir, "parent"); mkdirSync(parent); const parentLink = join(dir, "parent-link"); symlinkSync(parent, parentLink)
    assert.notEqual(run("install", artifact, m.sha256, join(parentLink, "installation")).status, 0, "symlinked destination parent")
    const link = join(dir, "symlink"); symlinkSync(binary, link)
    assert.notEqual(run("stage", link, target, join(dir, "linked")).status, 0, "source symlink")
    const old = join(dir, "old"); copyFileSync(stagedBinary, old); rmSync(stagedBinary); symlinkSync(old, stagedBinary)
    assert.notEqual(run("verify", artifact).status, 0, "artifact symlink")
  }
  console.log(`native package: ${target} stage, trusted-digest install, execution, verify and tamper checks passed`)
} finally { rmSync(dir, { recursive: true, force: true }) }
