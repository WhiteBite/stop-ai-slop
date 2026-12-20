#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"

const bin = resolve(process.argv[2] ?? "target/release/stop-ai-slop")
const root = mkdtempSync(join(tmpdir(), "slop-native-staged-"))
const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", STOP_AI_SLOP_LANG: "en" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete env[key]
function run(command, args, cwd, extraEnv = {}) {
  const p = spawnSync(command, args, { cwd, env: { ...env, ...extraEnv }, encoding: "utf8", timeout: 30000 })
  assert.equal(p.error, undefined, p.error?.message)
  return p
}
function git(cwd, ...args) { const p = run("git", args, cwd); assert.equal(p.status, 0, p.stderr); return p.stdout }
function check(cwd, ok, args = ["--staged", "--format", "json"]) {
  const p = run(bin, args, cwd)
  if (ok) assert.ok([0, 1].includes(p.status), p.stderr)
  else { assert.equal(p.status, 2, p.stderr); assert.equal(p.stdout, "") }
  return p
}
try {
  for (const format of ["sha1", "sha256"]) {
    const dir = join(root, format); mkdirSync(dir)
    const init = run("git", ["init", "-q", `--object-format=${format}`], dir)
    if (format === "sha256" && init.status !== 0) { console.log("sha256 Git unsupported: skipped"); continue }
    assert.equal(init.status, 0, init.stderr)
    git(dir, "config", "user.email", "test@example.org"); git(dir, "config", "user.name", "Test")
    // win32 forbids the double quote in filenames; spaces+Cyrillic still exercise path encoding there
    const name = process.platform === "win32" ? "space имя.ts" : 'space " имя.ts', path = join(dir, name)
    writeFileSync(path, "export const a = 1\n"); git(dir, "add", "."); git(dir, "commit", "-qm", "initial")
    writeFileSync(path, "export const a = 2\n"); git(dir, "add", ".")
    check(dir, true); check(dir, true, ["--integrity", "--staged", "--format", "json"])
    writeFileSync(path, "export const a = 3\n")
    assert.match(check(dir, false).stderr, /working file differs from staged version/)
    check(dir, false, ["--integrity", "--staged", "--format", "json"])
    rmSync(path); check(dir, false)
    writeFileSync(path, "export const a = 2\n"); check(dir, true)
    rmSync(path); git(dir, "add", "-u"); check(dir, true)
    writeFileSync(join(dir, "binary.ts"), Buffer.from([0, 1, 2])); git(dir, "add", ".")
    writeFileSync(join(dir, "binary.ts"), Buffer.from([0, 1, 3])); check(dir, false)
    rmSync(join(dir, "binary.ts")); git(dir, "reset", "-q", "HEAD", "--", "binary.ts")
    if (process.platform !== "win32") {
      writeFileSync(path, "export const a = 4\n"); git(dir, "add", ".")
      rmSync(path); symlinkSync("missing", path); check(dir, false)
      git(dir, "add", "--", name)
      rmSync(path); writeFileSync(path, "missing")
      assert.match(check(dir, false).stderr, /unsupported staged index entry/)
    }
    // An unmerged entry must be rejected even if a diff parser would omit it.
    git(dir, "reset", "-q", "--hard", "HEAD")
    const oid = git(dir, "rev-parse", "HEAD:" + name).trim()
    git(dir, "update-index", "--force-remove", "--", name)
    // update-index needs a pipe; keep raw bytes out of shell quoting.
    const writeIndex = spawnSync("git", ["update-index", "--index-info"], { cwd: dir, env, encoding: "utf8", input: `100644 ${oid} 1\t${name}\n100644 ${oid} 2\t${name}\n100644 ${oid} 3\t${name}\n`, timeout: 30000 })
    assert.equal(writeIndex.status, 0, writeIndex.stderr)
    assert.match(check(dir, false).stderr, /unmerged/)
  }
  console.log("native staged preflight: staged/worktree changes, deletion, binary, paths, symlink and SHA-1/SHA-256")
} finally { rmSync(root, { recursive: true, force: true }) }
