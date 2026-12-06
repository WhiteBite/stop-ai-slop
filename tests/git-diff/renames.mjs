#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { gitStagedDiff, parseUnifiedDiff } from "../../skill/scripts/src/runtime/git.mjs"
import { initGit, isolateGitEnvironment } from "../harness-install/git-fixture.mjs"
isolateGitEnvironment(); process.env.STOP_AI_SLOP_LANG = "en"
const root = mkdtempSync(join(tmpdir(), "slop-diff-renames-")), cli = resolve("skill/scripts/scan.mjs"), coship = resolve("skill/scripts/check-coship.mjs")
function git(...args) { const r = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { cwd: root, encoding: "utf8", timeout: 10000 }); assert.equal(r.status, 0, r.stderr); return r.stdout }
function run(file, ...args) { const r = spawnSync(process.execPath, [file, ...args], { cwd: root, encoding: "utf8", timeout: 30000 }); assert.equal(r.error, undefined, r.error?.message); return r }
try {
  initGit(root); mkdirSync(join(root, "skill/scripts/src"), { recursive: true })
  writeFileSync(join(root, "skill/scripts/src/markers.mjs"), "const a = 1\n")
  writeFileSync(join(root, "skill/scripts/src/baseline.mjs"), "const b = 1\n")
  writeFileSync(join(root, "old.ts"), "// alpha beta\n// gamma delta\nconst x = 1\n")
  git("add", "."); git("commit", "-qm", "base"); git("config", "diff.renames", "true"); git("config", "diff.relative", "true")
  git("mv", "skill/scripts/src/markers.mjs", "moved.mjs"); git("mv", "old.ts", "new.ts")
  writeFileSync(join(root, "skill/scripts/src/baseline.mjs"), "const b = 2\n"); git("add", ".")
  const diff = gitStagedDiff(root), parsed = parseUnifiedDiff(diff)
  assert.ok(parsed.has("new.ts")); assert.equal(parsed.get("new.ts").length, 3)
  assert.equal(run(cli, "--staged").status, 1)
  for (const args of [["--staged"], ["--diff", "HEAD"]]) {
    const out = run(coship, ...args); assert.equal(out.status, 1, out.stdout + out.stderr); assert.match(out.stdout, /markers\.mjs/); assert.match(out.stdout, /baseline\.mjs/)
  }
  console.log("Git diff renames: complete added content and coship deletions with configured rename detection passed")
} finally { rmSync(root, { recursive: true, force: true }) }
