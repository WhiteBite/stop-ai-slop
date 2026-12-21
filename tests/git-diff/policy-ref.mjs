#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { initGit, isolateGitEnvironment } from "../harness-install/git-fixture.mjs"

isolateGitEnvironment(); process.env.STOP_AI_SLOP_LANG = "en"
const root = mkdtempSync(join(tmpdir(), "slop-policy-ref-")), cli = resolve("skill/scripts/scan.mjs")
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

  // scenario 5: --policy-ref without --diff is rejected
  assert.equal(run("--staged", "--policy-ref", base).status, 2, "--policy-ref without --diff must be rejected")

  console.log("policy-ref: base config, .gitattributes and baseline govern the diff gate; head tampering neutralized")
} finally { rmSync(root, { recursive: true, force: true }) }
