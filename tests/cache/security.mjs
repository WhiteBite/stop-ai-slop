#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"
import { scanFilesCached } from "../../skill/scripts/src/ops/cache.mjs"
import { scanFiles } from "../../skill/scripts/src/runtime/git.mjs"
import { profileFor } from "../../skill/scripts/src/profiles.mjs"
import { genContext } from "../../skill/scripts/src/generated.mjs"

const root = mkdtempSync(join(tmpdir(), "slop-cache-sec-")), cli = resolve("skill/scripts/scan.mjs")
const file = join(root, "a.ts"), cache = join(root, "cache.json"), outside = join(root, "outside.txt")
const env = { ...process.env, STOP_AI_SLOP_CACHE: "1", STOP_AI_SLOP_CACHE_PATH: cache, STOP_AI_SLOP_LANG: "en" }
const scan = (args = ["scan", ".", "--cache"]) => spawnSync(process.execPath, [cli, ...args], { cwd: root, env, encoding: "utf8", timeout: 15000 })
try {
  const clean = "// alpha\nconst x = 1\n", slop = "// alpha\n// beta    \n"
  assert.equal(Buffer.byteLength(clean), Buffer.byteLength(slop)); writeFileSync(file, clean)
  const initial = scanFilesCached([file], root); assert.equal(initial.hits, 0); assert.equal(initial.misses, 1)
  const second = scanFilesCached([file], root); assert.equal(second.hits, 1); assert.deepEqual(second.findings, initial.findings)
  const oldTime = lstatSync(file).mtime; writeFileSync(file, slop); utimesSync(file, oldTime, oldTime)
  const changed = scanFilesCached([file], root); assert.equal(changed.hits, 0); assert.deepEqual(changed.findings, scanFiles([file], root)); assert.ok(changed.findings.length)
  changed.findings[0].rule = "attacker"; changed.findings[0].lines[0] = "mutated"
  const next = scanFilesCached([file], root); assert.equal(next.hits, 1); assert.deepEqual(next.findings, scanFiles([file], root))
  writeFileSync(join(root, ".gitattributes"), "*.ts linguist-generated\n")
  const generated = scanFilesCached([file], root, null, genContext(root, null)); assert.deepEqual(generated.findings, scanFiles([file], root, null, genContext(root, null))); assert.equal(generated.findings.length, 0)
  writeFileSync(join(root, ".gitattributes"), "*.js linguist-generated\n")
  const changedAttrs = scanFilesCached([file], root, null, genContext(root, null)); assert.deepEqual(changedAttrs.findings, scanFiles([file], root, null, genContext(root, null))); assert.ok(changedAttrs.findings.length)
  const noRule = scanFilesCached([file], root, { maxLength: 1 }); assert.deepEqual(noRule.findings, scanFiles([file], root, { maxLength: 1 }))
  const profile = profileFor(file), original = profile.noMultiLine
  try {
    profile.noMultiLine = true
    assert.deepEqual(scanFilesCached([file], root).findings, scanFiles([file], root))
  } finally { if (original === undefined) delete profile.noMultiLine; else profile.noMultiLine = original }
  const inherited = Object.create({ maxLength: 1 })
  assert.deepEqual(scanFilesCached([file], root, inherited).findings, scanFiles([file], root, inherited))
  const lruFiles = []
  for (let i = 0; i < 257; i++) { const path = join(root, `lru-${i}.ts`); writeFileSync(path, "const x = 1\n"); lruFiles.push(path) }
  scanFilesCached(lruFiles, root); assert.equal(scanFilesCached([lruFiles[0]], root).misses, 1)
  for (const path of lruFiles) rmSync(path)
  writeFileSync(cache, JSON.stringify({ key: "fake", entries: { "a.ts": { findings: [] } } }))
  const poison = readFileSync(cache, "utf8"), out = scan(); assert.equal(out.status, 1, out.stderr); assert.match(out.stdout, /multi-line-comment/); assert.equal(readFileSync(cache, "utf8"), poison)
  writeFileSync(outside, "foreign data\n"); rmSync(cache)
  if (process.platform !== "win32") {
    for (const kind of ["symlink", "hardlink", "fifo"]) {
      if (kind === "symlink") symlinkSync(outside, cache)
      else if (kind === "hardlink") linkSync(outside, cache)
      else assert.equal(spawnSync("mkfifo", [cache]).status, 0)
      const result = scan(); assert.equal(result.error, undefined, result.error?.message); assert.equal(result.status, 1, result.stderr)
      assert.equal(readFileSync(outside, "utf8"), "foreign data\n"); rmSync(cache)
    }
    const sourceTarget = join(root, "safe.txt"); writeFileSync(sourceTarget, "const x = 1\n"); rmSync(file); symlinkSync(sourceTarget, file)
    const refused = scan(); assert.equal(refused.status, 2, refused.stderr); rmSync(file); writeFileSync(file, slop)
  }
  assert.throws(() => scanFilesCached(Array(10001).fill(file), root), /10000/)
  const binary = join(root, "binary.ts"); writeFileSync(binary, Buffer.alloc(4 * 1024 * 1024))
  assert.throws(() => scanFilesCached(Array(65).fill(binary), root), /256 MiB/)
  mkdirSync(cache); const dir = scan(); assert.equal(dir.status, 1, dir.stderr)
  console.log("cache: process-local exact-content hits, policy changes, limits and hostile cache paths passed")
} finally { rmSync(root, { recursive: true, force: true }) }
