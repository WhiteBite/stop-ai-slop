#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { gitStagedDiff } from "../../skill/scripts/src/runtime/git.mjs"
import { checkIntegrityDiff, parseDiffChanges } from "../../skill/scripts/src/integrity/checks.mjs"
import { initGit, isolateGitEnvironment } from "../harness-install/git-fixture.mjs"
isolateGitEnvironment(); process.env.STOP_AI_SLOP_LANG = "en"
const root = mkdtempSync(join(tmpdir(), "slop-integrity-deletions-")), cli = resolve("skill/scripts/scan.mjs")
function git(...args) { const r = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { cwd: root, encoding: "utf8", timeout: 10000 }); assert.equal(r.status, 0, r.stderr); return r.stdout }
function run(...args) { const r = spawnSync(process.execPath, [cli, ...args, "--format", "json"], { cwd: root, encoding: "utf8", timeout: 30000 }); assert.equal(r.error, undefined, r.error?.message); return r }
try {
  initGit(root); mkdirSync(join(root, "tests")); mkdirSync(join(root, "src")); mkdirSync(join(root, ".github/workflows"), { recursive: true })
  const testName = process.platform === "win32" ? "tests/a space.test.ts" : "tests/a\nspace.test.ts"
  for (const [name, content] of [[testName, "// expect(commented)\nexpect(value).toBe(1)\n"], [".github/workflows/check.yml", "name: check\n"], ["AGENTS.md", "always run tests\n"], ["src/a.ts", "const x = 1\n"], ["tests/no-assert.test.ts", "// expect(x)\nconst x = 1\n"]]) writeFileSync(join(root, name), content)
  git("add", "."); git("commit", "-qm", "base")
  git("rm", "--", testName, ".github/workflows/check.yml", "AGENTS.md", "tests/no-assert.test.ts")
  writeFileSync(join(root, "src/a.ts"), "const x = 2\n"); git("add", "src/a.ts")
  const diff = gitStagedDiff(root), parsed = parseDiffChanges(diff)
  assert.equal(parsed.get(testName).isDeleted, true); assert.equal(parsed.get(testName).removed.length, 2)
  const found = checkIntegrityDiff(diff, root)
  const has = (path, rule) => found.some((f) => f.rel === path && f.rule === rule)
  assert.ok(has(testName, "integrity/assert-drop")); assert.ok(!has("tests/no-assert.test.ts", "integrity/assert-drop"))
  assert.ok(has(".github/workflows/check.yml", "integrity/harness-tamper")); assert.ok(has("AGENTS.md", "integrity/harness-tamper"))
  const excluded = checkIntegrityDiff(diff, root, { excludePaths: [testName] }); assert.ok(!excluded.some((f) => f.rel === testName))
  for (const args of [["--integrity", "--staged"], ["--harness", "--staged"], ["--integrity", "--diff", "HEAD"]]) {
    const out = run(...args); assert.equal(out.status, 1, out.stderr); const ds = JSON.parse(out.stdout).diagnostics
    assert.ok(ds.some((d) => d.location.path === testName && d.ruleId === "integrity/assert-drop")); assert.ok(ds.some((d) => d.location.path === "AGENTS.md" && d.ruleId === "integrity/harness-tamper"))
  }
  git("reset", "--hard", "-q", "HEAD"); git("mv", testName, "tests/moved.test.ts")
  const moved = checkIntegrityDiff(gitStagedDiff(root), root)
  assert.ok(moved.some((f) => f.rel === testName && f.rule === "integrity/assert-drop"))
  console.log("integrity: deleted test assertions, guardrails and harness config via real Git passed")
} finally { rmSync(root, { recursive: true, force: true }) }
