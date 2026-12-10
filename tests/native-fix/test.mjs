#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, linkSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
const native = resolve(process.argv[2] ?? "target/debug/stop-ai-slop")
const dir = mkdtempSync(join(tmpdir(), "slop-native-fix-")), project = join(dir, "project"); mkdirSync(project)
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
const file = (name) => join(project, name)
function run(args, cwd = project, extra = {}) {
  const out = spawnSync(native, args, { cwd, env: { ...env, ...extra }, encoding: "utf8", timeout: 30000 })
  assert.equal(out.error, undefined, out.error?.message); assert.equal(out.signal, null)
  return out
}
try {
  const a = "const x = 1\n// alpha beta\n// gamma delta\nconst y = 2\n"
  const b = "const x = 1\r\n// one sentence\r\n// next sentence\r\nconst y = 2\r\n"
  writeFileSync(file("a.ts"), a); writeFileSync(file("b.ts"), b)
  const preview = run(["--fix", "--dry-run"])
  assert.equal(preview.status, 0, preview.stderr); assert.match(preview.stdout, /--- a\/a\.ts/); assert.ok(preview.stdout.includes("-// alpha beta"), preview.stdout)
  assert.equal(readFileSync(file("a.ts"), "utf8"), a); assert.equal(readFileSync(file("b.ts"), "utf8"), b)
  const fixed = run(["--fix"])
  assert.equal(fixed.status, 0, fixed.stderr); assert.match(fixed.stdout, /applied: 4 fix\(es\) in 2 file\(s\)/)
  assert.equal(readFileSync(file("a.ts"), "utf8"), "const x = 1\nconst y = 2\n")
  assert.equal(readFileSync(file("b.ts"), "utf8"), "const x = 1\r\nconst y = 2\r\n")
  assert.equal(run(["--fix"]).status, 0)
  writeFileSync(file("a.ts"), a)
  writeFileSync(file(".stop-ai-slop.yaml"), "rules:\n  multi-line-comment: off\n")
  assert.equal(run(["--fix"]).status, 0); assert.equal(readFileSync(file("a.ts"), "utf8"), a)
  rmSync(file(".stop-ai-slop.yaml"))
  writeFileSync(file("gen.ts"), "// @generated\n// alpha beta\n// gamma delta\nconst y = 2\n")
  const generated = readFileSync(file("gen.ts"), "utf8")
  assert.equal(run(["--fix"]).status, 0); assert.equal(readFileSync(file("gen.ts"), "utf8"), generated)
  rmSync(file("gen.ts"))
  const inline = "const old = 1 // was x, now y\n"
  writeFileSync(file("inline.ts"), inline)
  const repaired = run(["--fix"])
  assert.equal(repaired.status, 0, repaired.stderr)
  assert.equal(readFileSync(file("inline.ts"), "utf8"), "const old = 1\n")
  rmSync(file("inline.ts"))
  const steps = "const a = 1\n// step 1: do the thing\n// step 2: do another\nconst b = 2\n"
  writeFileSync(file("steps.ts"), steps)
  assert.equal(run(["--fix"]).status, 0)
  assert.equal(readFileSync(file("steps.ts"), "utf8"), "const a = 1\nconst b = 2\n")
  rmSync(file("steps.ts"))
  const invisible = "const r = 1\u200b + 2\n"
  writeFileSync(file("zw.ts"), invisible)
  assert.equal(run(["--fix"]).status, 0)
  assert.equal(readFileSync(file("zw.ts"), "utf8"), "const r = 1 + 2\n")
  rmSync(file("zw.ts"))
  const suppressed = "const x = 1\n// stop-ai-slop-ignore-next-line\n// alpha beta\n// gamma delta\n"
  writeFileSync(file("suppressed.ts"), suppressed)
  run(["--fix"]); assert.match(readFileSync(file("suppressed.ts"), "utf8"), /stop-ai-slop-ignore-next-line/)
  rmSync(file("suppressed.ts"))
  writeFileSync(file("a.ts"), a); writeFileSync(file("bad.ts"), Buffer.from([0xff, 0xfe, 0, 0]))
  const nonUtf = run(["--fix"]); assert.equal(nonUtf.status, 2); assert.match(nonUtf.stderr, /non-UTF-8/); assert.equal(readFileSync(file("a.ts"), "utf8"), a)
  rmSync(file("bad.ts")); writeFileSync(file("mixed.ts"), "const x = 1\r\n// alpha beta\n// gamma delta\r\n")
  const mixed = run(["--fix"]); assert.equal(mixed.status, 2); assert.match(mixed.stderr, /line endings/); assert.equal(readFileSync(file("a.ts"), "utf8"), a)
  rmSync(file("mixed.ts"))
  for (const args of [["--fix", "--staged"], ["--diff", "HEAD", "--fix"], ["--fix", "--format", "json"], ["--fix", "--harness"], ["--fix", "--baseline-write"], ["--dry-run"]]) assert.equal(run(args).status, 2, args.join(" "))
  if (process.platform !== "win32") {
    writeFileSync(file("z.ts"), a); chmodSync(file("z.ts"), 0o444)
    assert.equal(run(["--fix"]).status, 2); assert.equal(readFileSync(file("a.ts"), "utf8"), a); assert.equal(readFileSync(file("z.ts"), "utf8"), a)
    chmodSync(file("z.ts"), 0o644); rmSync(file("z.ts"))
    chmodSync(file("a.ts"), 0o444)
    assert.equal(run(["--fix", "a.ts"]).status, 2); assert.equal(readFileSync(file("a.ts"), "utf8"), a); chmodSync(file("a.ts"), 0o644)
    const outside = join(dir, "outside.ts"); writeFileSync(outside, a)
    symlinkSync(outside, file("link.ts")); assert.equal(run(["--fix", "link.ts"]).status, 2); assert.equal(readFileSync(outside, "utf8"), a); rmSync(file("link.ts"))
    linkSync(outside, file("hard.ts")); assert.equal(run(["--fix", "hard.ts"]).status, 2); assert.equal(readFileSync(outside, "utf8"), a); rmSync(file("hard.ts"))
    assert.equal(run(["--fix", outside]).status, 2); assert.equal(readFileSync(outside, "utf8"), a)
  }
  assert.ok(!readdirSync(project).some((name) => name.startsWith(".stop-ai-slop-write.")))
  console.log("native fix: dry run, safe comment-only edits, EOL, config and preflight safety passed")
} finally { rmSync(dir, { recursive: true, force: true }) }
