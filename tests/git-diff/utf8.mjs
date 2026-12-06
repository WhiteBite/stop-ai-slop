#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { diffHeaderPath, gitDiffRef, gitStagedDiff } from "../../skill/scripts/src/runtime/git.mjs"
import { initGit, isolateGitEnvironment } from "../harness-install/git-fixture.mjs"
isolateGitEnvironment(); process.env.STOP_AI_SLOP_LANG = "en"
const root = mkdtempSync(join(tmpdir(), "slop-diff-utf8-")), cli = resolve("skill/scripts/scan.mjs"), coship = resolve("skill/scripts/check-coship.mjs")
function git(...args) { const r = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { cwd: root, encoding: "utf8", timeout: 10000 }); assert.equal(r.status, 0, r.stderr); return r.stdout }
function run(file, ...args) { const r = spawnSync(process.execPath, [file, ...args], { cwd: root, encoding: "utf8", timeout: 30000 }); assert.equal(r.error, undefined, r.error?.message); return r }
try {
  assert.equal(diffHeaderPath('"b/caf\\303\\251.ts"', 'b'), "café.ts")
  for (const h of ['"b/\\377.ts"', '"b/\\400.ts"', '"b/\\3.ts"', '"b/\\q.ts"']) assert.throws(() => diffHeaderPath(h, "b"), /invalid/i)
  initGit(root); writeFileSync(join(root, "a.ts"), "const a = 1\n"); git("add", "a.ts"); git("commit", "-qm", "base")
  writeFileSync(join(root, "a.ts"), Buffer.from([0x2f, 0x2f, 0x20, 0xff, 0x0a])); git("add", "a.ts")
  for (const read of [() => gitStagedDiff(root), () => gitDiffRef("HEAD", root)]) assert.throws(read, /invalid UTF-8/i)
  for (const [file, args] of [[cli, ["--staged"]], [cli, ["--diff", "HEAD"]], [cli, ["--harness", "--staged"]], [coship, ["--staged"]]]) {
    const r = run(file, ...args); assert.equal(r.status, 2, r.stdout + r.stderr); assert.match(r.stderr, /invalid UTF-8/i)
  }
  git("reset", "--hard", "-q", "HEAD")
  if (process.platform !== "win32") {
    const path = Buffer.concat([Buffer.from(root + "/"), Buffer.from([0xff]), Buffer.from(".ts")])
    writeFileSync(path, "// comment one\n// comment two\n"); git("add", "-A")
    for (const read of [() => gitStagedDiff(root), () => gitDiffRef("HEAD", root)]) assert.throws(read, /invalid UTF-8/i)
    for (const args of [["--staged"], ["--diff", "HEAD"]]) { const r = run(cli, ...args); assert.equal(r.status, 2); assert.match(r.stderr, /invalid UTF-8/i) }
  }
  console.log("Git diff: invalid UTF-8 bytes, paths and C escapes fail closed")
} finally { rmSync(root, { recursive: true, force: true }) }
