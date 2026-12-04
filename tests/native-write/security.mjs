#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
if (process.platform !== "linux") { console.log("native write security: Linux test skipped"); process.exit(0) }
const root = mkdtempSync(join(tmpdir(), "slop-native-write-")), cli = resolve(process.argv[2] ?? "target/release/stop-ai-slop")
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
function run(dir, args) { const r = spawnSync(cli, args, { cwd: dir, env, encoding: "utf8", timeout: 10000 }); assert.equal(r.error, undefined, r.error?.message); assert.equal(r.signal, null); return r }
try {
  for (const kind of ["fifo", "symlink", "hardlink", "directory", "oversize", "readonly"]) {
    const dir = join(root, kind); mkdirSync(dir); writeFileSync(join(dir, "a.ts"), "const x = 1\n")
    const target = join(dir, "stop-ai-slop.baseline.txt"), foreign = join(root, `${kind}.foreign`); writeFileSync(foreign, "foreign\n")
    if (kind === "fifo") assert.equal(spawnSync("mkfifo", [target]).status, 0)
    if (kind === "symlink") symlinkSync(foreign, target)
    if (kind === "hardlink") linkSync(foreign, target)
    if (kind === "directory") mkdirSync(target)
    if (kind === "oversize") writeFileSync(target, "x".repeat(4 * 1024 * 1024 + 1))
    if (kind === "readonly") { writeFileSync(target, "baseline\n"); chmodSync(target, 0o444) }
    const before = ["fifo", "directory"].includes(kind) ? null : readFileSync(target)
    assert.equal(run(dir, ["--baseline-write"]).status, 2, kind)
    assert.equal(readFileSync(foreign, "utf8"), "foreign\n")
    if (before) assert.deepEqual(readFileSync(target), before)
    assert.ok(!readdirSync(dir).some(name => name.endsWith(".tmp")))
  }
  const dir = join(root, "fix"); mkdirSync(dir); const good = join(dir, "a.ts"), bad = join(dir, "z.ts")
  const original = "const x = 1\n// first comment\n// second comment\n"; writeFileSync(good, original); writeFileSync(bad, "x".repeat(4 * 1024 * 1024 + 1))
  assert.equal(run(dir, ["--fix"]).status, 2); assert.equal(readFileSync(good, "utf8"), original); rmSync(bad)
  assert.equal(spawnSync("mkfifo", [bad]).status, 0); assert.equal(run(dir, ["--fix", "z.ts"]).status, 2); assert.equal(readFileSync(good, "utf8"), original)
  rmSync(bad); assert.equal(run(dir, ["--fix"]).status, 0); assert.ok(!readFileSync(good, "utf8").includes("first comment"))
  assert.ok(existsSync(good))
  console.log("native write: bounded snapshots, FIFO, link, mode and preflight safety passed")
} finally { rmSync(root, { recursive: true, force: true }) }
