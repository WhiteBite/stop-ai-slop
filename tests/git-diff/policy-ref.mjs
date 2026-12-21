#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { initGit, isolateGitEnvironment } from "../harness-install/git-fixture.mjs"

isolateGitEnvironment(); process.env.STOP_AI_SLOP_LANG = "en"
const root = mkdtempSync(join(tmpdir(), "slop-policy-ref-")), cli = resolve("skill/scripts/scan.mjs"), triage = resolve("skill/scripts/pr-triage.mjs")
function git(...args) { const r = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { cwd: root, encoding: "utf8", timeout: 10000 }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim() }
function run(...args) { const r = spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8", timeout: 30000 }); assert.equal(r.error, undefined, r.error?.message); return r }
const slop = "const x = 0\n// first\n// second\n"
try {
  initGit(root)
  writeFileSync(join(root, "a.ts"), "const x = 0\n")
  git("add", "."); git("commit", "-qm", "base")
  const base = git("rev-parse", "HEAD")

  // scenario 1: the PR disables the rule in head config — head policy passes, base policy must still fire
  writeFileSync(join(root, ".stop-ai-slop.yaml"), "rules:\n  multi-line-comment: off\n")
  writeFileSync(join(root, "a.ts"), slop)
  git("add", "."); git("commit", "-qm", "pr weakens config")
  assert.equal(run("--diff", base).status, 0, "head config must pass without --policy-ref (the hole)")
  const fixed = run("--diff", base, "--policy-ref", base)
  assert.equal(fixed.status, 1, fixed.stderr)
  assert.match(fixed.stdout, /multi-line-comment/)
  const harnessFixed = run("--harness", "--diff", base, "--policy-ref", base)
  assert.equal(harnessFixed.status, 1, harnessFixed.stderr)
  assert.match(harnessFixed.stdout, /multi-line-comment/)

  // scenario 2: the PR adds a .gitattributes marking everything generated — base policy must ignore it
  git("checkout", "-q", "-b", "gitattr-evasion", base)
  writeFileSync(join(root, ".gitattributes"), "*.ts linguist-generated\n")
  writeFileSync(join(root, "a.ts"), slop)
  git("add", "."); git("commit", "-qm", "pr adds gitattributes")
  assert.equal(run("--diff", base).status, 0, "head .gitattributes exempts without --policy-ref (the hole)")
  const attrFixed = run("--diff", base, "--policy-ref", base)
  assert.equal(attrFixed.status, 1, attrFixed.stderr)
  assert.match(attrFixed.stdout, /multi-line-comment/)

  // scenario 3: a base config that relaxes a rule is honored — policy change lands only through the base
  git("checkout", "-q", "-b", "base-relaxes", base)
  writeFileSync(join(root, ".stop-ai-slop.yaml"), "rules:\n  multi-line-comment: off\n")
  git("add", "."); git("commit", "-qm", "base relaxes rule")
  const relaxedBase = git("rev-parse", "HEAD")
  writeFileSync(join(root, ".stop-ai-slop.yaml"), "rules: {}\n")
  writeFileSync(join(root, "a.ts"), slop)
  git("add", "."); git("commit", "-qm", "pr tightens config")
  const relaxed = run("--diff", relaxedBase, "--policy-ref", relaxedBase)
  assert.equal(relaxed.status, 0, `base-relaxed policy must govern: ${relaxed.stdout} ${relaxed.stderr}`)

  // scenario 4: malformed base baseline fails closed even when the head baseline is fine
  git("checkout", "-q", "-b", "bad-baseline", base)
  writeFileSync(join(root, "stop-ai-slop.baseline.txt"), "not a baseline line at all\n")
  git("add", "."); git("commit", "-qm", "base with malformed baseline")
  const badBase = git("rev-parse", "HEAD")
  writeFileSync(join(root, "stop-ai-slop.baseline.txt"), "# slop-gate baseline v2: relpath:line + fp:<hash>\n")
  writeFileSync(join(root, "a.ts"), slop)
  git("add", "."); git("commit", "-qm", "pr fixes baseline")
  assert.equal(run("--diff", badBase, "--policy-ref", badBase).status, 2, "malformed base baseline must fail closed")

  // a malformed head baseline would govern full scans after merge
  git("checkout", "-q", "-b", "head-breaks-baseline", base)
  writeFileSync(join(root, "stop-ai-slop.baseline.txt"), "# slop-gate baseline v2: relpath:line + fp:<hash>\n")
  git("add", "."); git("commit", "-qm", "base with valid baseline")
  const validBaselineBase = git("rev-parse", "HEAD")
  writeFileSync(join(root, "stop-ai-slop.baseline.txt"), "garbage\n")
  writeFileSync(join(root, "a.ts"), "const x = 1\n")
  git("add", "."); git("commit", "-qm", "pr breaks baseline")
  assert.equal(run("--diff", validBaselineBase, "--policy-ref", validBaselineBase).status, 2, "malformed head baseline must fail closed")

  // PR-body scans use the diff solely as policy context
  git("checkout", "-q", "-b", "pr-triage-policy", base)
  writeFileSync(join(root, ".stop-ai-slop.yaml"), "harnessRules:\n  prose/pr-slop: off\n")
  git("add", "."); git("commit", "-qm", "pr disables prose rule")
  const event = join(root, "event.json")
  writeFileSync(event, JSON.stringify({ pull_request: { body: "Various bug fixes and improvements\n" } }))
  const triaged = spawnSync(process.execPath, [triage, base, "text", "true", "false", event], { cwd: root, encoding: "utf8", timeout: 120000 })
  assert.equal(triaged.error, undefined, triaged.error?.message)
  assert.equal(triaged.status, 1, triaged.stdout + triaged.stderr)
  assert.match(triaged.stdout, /prose\/pr-slop/)

  // generated exemptions already present in the base are intentional policy
  git("checkout", "-q", "-b", "base-generated-positive", base)
  writeFileSync(join(root, ".gitattributes"), "*.ts linguist-generated\n")
  git("add", "."); git("commit", "-qm", "base marks typescript generated")
  const generatedBase = git("rev-parse", "HEAD")
  writeFileSync(join(root, "a.ts"), slop)
  git("add", "."); git("commit", "-qm", "pr adds slop")
  assert.equal(run("--diff", generatedBase, "--policy-ref", generatedBase).status, 0, "base-generated exemption must be honored")

  // a nested override added by the PR is head policy and cannot alter the base decision
  mkdirSync(join(root, "sub"), { recursive: true })
  writeFileSync(join(root, "sub/.gitattributes"), "*.ts -linguist-generated\n")
  writeFileSync(join(root, "sub/a.ts"), slop)
  git("add", "."); git("commit", "-qm", "pr adds nested override")
  assert.match(git("check-attr", "linguist-generated", "--", "sub/a.ts"), /: unset$/)
  assert.equal(run("--diff", generatedBase).status, 1, "head attributes govern a scan without --policy-ref")
  assert.equal(run("--diff", generatedBase, "--policy-ref", generatedBase).status, 0, "base attributes govern a --policy-ref scan")

  // a nested positive override added by the PR is real git metadata but still head policy
  git("checkout", "-q", "-b", "nested-positive-base", base)
  writeFileSync(join(root, ".gitattributes"), "*.ts -linguist-generated\n")
  git("add", "."); git("commit", "-qm", "base unmarks typescript generated")
  const negativeGeneratedBase = git("rev-parse", "HEAD")
  mkdirSync(join(root, "sub"), { recursive: true })
  writeFileSync(join(root, "sub/.gitattributes"), "*.ts linguist-generated\n")
  writeFileSync(join(root, "sub/a.ts"), slop)
  git("add", "."); git("commit", "-qm", "pr adds nested generated exemption")
  assert.match(git("check-attr", "linguist-generated", "--", "sub/a.ts"), /: set$/)
  assert.equal(run("--diff", negativeGeneratedBase).status, 1, "nested positive attributes are not parsed even without --policy-ref")
  assert.equal(run("--diff", negativeGeneratedBase, "--policy-ref", negativeGeneratedBase).status, 1, "head-added nested exemption must not apply")

  // deleting a restrictive nested override cannot widen the base exemption policy
  git("checkout", "-q", "-b", "nested-delete-base", base)
  mkdirSync(join(root, "sub"), { recursive: true })
  writeFileSync(join(root, ".gitattributes"), "*.ts linguist-generated\n")
  writeFileSync(join(root, "sub/.gitattributes"), "*.ts -linguist-generated\n")
  writeFileSync(join(root, "sub/a.ts"), "const x = 0\n")
  git("add", "."); git("commit", "-qm", "base has nested restrictive override")
  const nestedBase = git("rev-parse", "HEAD")
  rmSync(join(root, "sub/.gitattributes"))
  writeFileSync(join(root, "sub/a.ts"), slop)
  git("add", "-A"); git("commit", "-qm", "pr deletes nested override")
  assert.equal(run("--diff", nestedBase).status, 0, "without --policy-ref the deletion widens the exemption")
  const deleteFixed = run("--diff", nestedBase, "--policy-ref", nestedBase)
  assert.equal(deleteFixed.status, 1, deleteFixed.stderr)
  assert.match(deleteFixed.stdout, /sub\/a\.ts/)

  // moving a nested override keeps base-tree path attribution under --policy-ref
  git("checkout", "-q", "-b", "nested-move-base", base)
  mkdirSync(join(root, "old"), { recursive: true }); mkdirSync(join(root, "new"), { recursive: true })
  writeFileSync(join(root, ".gitattributes"), "*.ts linguist-generated\n")
  writeFileSync(join(root, "old/.gitattributes"), "*.ts -linguist-generated\n")
  writeFileSync(join(root, "old/a.ts"), "const x = 0\n")
  writeFileSync(join(root, "new/a.ts"), "const x = 0\n")
  git("add", "."); git("commit", "-qm", "base has movable nested override")
  const moveBase = git("rev-parse", "HEAD")
  renameSync(join(root, "old/.gitattributes"), join(root, "new/.gitattributes"))
  writeFileSync(join(root, "old/a.ts"), slop)
  writeFileSync(join(root, "new/a.ts"), slop)
  git("add", "-A"); git("commit", "-qm", "pr moves nested override")
  const moved = run("--diff", moveBase, "--policy-ref", moveBase)
  assert.equal(moved.status, 1, moved.stderr)
  assert.match(moved.stdout, /old\/a\.ts/)
  assert.doesNotMatch(moved.stdout, /new\/a\.ts/)

  // --policy-ref requires a diff scope
  assert.equal(run("--staged", "--policy-ref", base).status, 2, "--policy-ref without --diff must be rejected")

  console.log("policy-ref: base config, .gitattributes and baseline govern the diff gate; head tampering neutralized")
} finally { rmSync(root, { recursive: true, force: true }) }
