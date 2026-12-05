#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { gitDiffRef, parseUnifiedDiff } from "../../skill/scripts/src/runtime/git.mjs"
import { initGit, isolateGitEnvironment } from "../harness-install/git-fixture.mjs"

isolateGitEnvironment(); process.env.STOP_AI_SLOP_LANG = "en"
const root = mkdtempSync(join(tmpdir(), "slop-diff-revs-")), cli = resolve("skill/scripts/scan.mjs"), coship = resolve("skill/scripts/check-coship.mjs")
function git(...args) { const r = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { cwd: root, encoding: "utf8", timeout: 10000 }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim() }
function run(file, ...args) { const r = spawnSync(process.execPath, [file, ...args], { cwd: root, encoding: "utf8", timeout: 30000 }); assert.equal(r.error, undefined, r.error?.message); return r }
try {
  initGit(root); writeFileSync(join(root, "a.ts"), "const x = 0\n"); git("add", "a.ts"); git("commit", "-qm", "base"); git("tag", "-a", "test-tag", "-m", "tag")
  const sha = git("rev-parse", "HEAD")
  writeFileSync(join(root, "a.ts"), "const x = 0\n// first\n// second\n")
  for (const ref of ["HEAD", sha, "test-tag", "HEAD^0"]) {
    assert.ok(parseUnifiedDiff(gitDiffRef(ref, root)).has("a.ts"), ref)
    const out = run(cli, "--diff", ref); assert.equal(out.status, 1, `${ref}: ${out.stderr}`); assert.match(out.stdout, /multi-line-comment/)
  }
  const output = join(root, "injected")
  for (const ref of ["-R", "--output=" + output, "HEAD..HEAD", "HEAD...HEAD", "missing-ref", "x".repeat(1025)]) {
    assert.throws(() => gitDiffRef(ref, root))
    if (!ref.startsWith("--")) {
      for (const mode of [["--diff", ref], ["--integrity", "--diff", ref], ["--harness", "--diff", ref]]) assert.equal(run(cli, ...mode).status, 2, mode.join(" "))
      assert.equal(run(coship, "--diff", ref).status, 2, ref)
    }
  }
  assert.equal(existsSync(output), false)
  console.log("Git diff revisions: single verified commit, option/range refusal and fail-closed coship passed")
} finally { rmSync(root, { recursive: true, force: true }) }
