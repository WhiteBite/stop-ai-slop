#!/usr/bin/env node
// Exercise generators on a disposable copy; never mutate the caller's working tree.
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { readManifest, validateManifest } from "./generator-manifest.mjs"
import { discoverGenerators } from "../../skill/scripts/check-generator-ci.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url))
const manifest = readManifest()
assert.deepEqual(validateManifest(manifest, discoverGenerators(root), (p) => { try { return lstatSync(resolve(root, p)).isFile() } catch { return false } }), [])
const dir = mkdtempSync(join(tmpdir(), "slop-generators-"))
const hash = (data) => createHash("sha256").update(data).digest("hex")
function snapshot(dir, base = dir, result = new Map()) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git") continue
    const full = join(dir, entry.name), rel = full.slice(base.length + 1).replaceAll("\\", "/")
    if (entry.isDirectory()) snapshot(full, base, result)
    else if (entry.isFile()) result.set(rel, hash(readFileSync(full)))
    else throw new Error(`unexpected non-regular path in copy: ${rel}`)
  }
  return result
}
function run(script, mode) {
  const r = spawnSync(process.execPath, [script, mode], { cwd: dir, encoding: "utf8", timeout: 120000, maxBuffer: 4 * 1024 * 1024 })
  if (r.error || r.signal) throw new Error(`${script} ${mode}: ${r.error ?? r.signal}`)
  return r
}
try {
  const paths = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root }).toString("utf8").split("\0").filter(Boolean)
  for (const path of new Set(paths)) {
    const from = resolve(root, path), stat = lstatSync(from)
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`cannot copy non-regular path: ${path}`)
    const to = join(dir, path); mkdirSync(dirname(to), { recursive: true }); copyFileSync(from, to)
  }
  // Several generators inspect Git metadata; provide an isolated repository.
  execFileSync("git", ["init", "-q"], { cwd: dir })
  let count = 0
  for (const { script, outputs } of manifest.generators) {
    const before = snapshot(dir)
    const baseline = run(script, "--check")
    assert.equal(baseline.status, 0, `${script} baseline: ${baseline.stderr}`)
    assert.deepEqual(snapshot(dir), before, `${script} --check changed copied files`)
    for (const output of outputs) {
      const target = join(dir, output), original = readFileSync(target)
      let changed
      if (script.endsWith("/gen-docs.mjs")) {
        const text = original.toString("utf8"), marker = "<!-- stop-ai-slop:rules:start -->"
        assert(text.includes(marker)); changed = text.replace(marker, `${marker}\ncorrupted-generated-block`)
      } else if (script.endsWith("/gen-schema.mjs")) {
        const text = original.toString("utf8")
        changed = text.replace(/\/v\d+\.\d+\.\d+\//, "/v0.0.0/")
        assert.notEqual(changed, text, "schema version mutation did not apply")
      } else changed = Buffer.concat([original, Buffer.from("\n")])
      writeFileSync(target, changed)
      const corrupted = snapshot(dir)
      const stale = run(script, "--check")
      assert.notEqual(stale.status, 0, `${script} accepted corrupted ${output}`)
      assert.deepEqual(snapshot(dir), corrupted, `${script} --check modified copied files`)
      if (!script.endsWith("/gen-detbench.mjs")) {
        const write = run(script, "--write")
        assert.equal(write.status, 0, `${script} --write: ${write.stderr}`)
        assert.deepEqual(readFileSync(target), original, `${script} did not restore ${output}`)
        assert.equal(run(script, "--check").status, 0, `${script} failed after restoring ${output}`)
      } else writeFileSync(target, original) // --write mines an external audit log; it is not a reproducible inverse.
      assert.deepEqual(snapshot(dir), before, `${script} modified files outside its restored output`)
      count++
    }
  }
  console.log(`generator behavior: ${manifest.generators.length} clean checks, ${count} output mutations rejected and restored in an isolated copy`)
} finally { rmSync(dir, { recursive: true, force: true }) }
