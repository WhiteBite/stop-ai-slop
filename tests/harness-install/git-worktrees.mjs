#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { initGit, isolateGitEnvironment } from "./git-fixture.mjs"

isolateGitEnvironment()
process.env.STOP_AI_SLOP_LANG = "en"
const parent = realpathSync(mkdtempSync(join(tmpdir(), "slop-git-install-"))), scanner = resolve("skill/scripts/scan.mjs")
function git(cwd, ...args) {
  const r = spawnSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args], { cwd, encoding: "utf8", timeout: 30000 })
  assert.equal(r.error, undefined, r.error?.message); return r
}
function ok(r) { assert.equal(r.status, 0, r.stderr || r.stdout) }
function install(cwd) { return spawnSync(process.execPath, [scanner, "--install"], { cwd, encoding: "utf8", timeout: 30000 }) }
function exercise(cwd, hook) {
  writeFileSync(join(cwd, "package.json"), '{"name":"fixture"}\n')
  const commitMsgHook = join(dirname(hook), "commit-msg")
  const first = install(cwd); ok(first); assert.ok(existsSync(hook), hook); assert.ok(existsSync(commitMsgHook), commitMsgHook)
  const before = readFileSync(hook, "utf8"), beforeMsg = readFileSync(commitMsgHook, "utf8"), again = install(cwd); ok(again)
  assert.equal(readFileSync(hook, "utf8"), before); assert.equal(readFileSync(commitMsgHook, "utf8"), beforeMsg)
  if (process.platform === "win32") return
  writeFileSync(join(cwd, "sample.ts"), "const x = 1\n// first explanation\n// second explanation\n")
  ok(git(cwd, "add", "sample.ts"))
  const blocked = git(cwd, "commit", "-m", "blocked")
  assert.notEqual(blocked.status, 0); assert.match(blocked.stderr + blocked.stdout, /multi-line-comment/)
  writeFileSync(join(cwd, "sample.ts"), "const x = 1\n")
  ok(git(cwd, "add", "sample.ts")); ok(git(cwd, "commit", "-m", "clean"))
}
try {
  const plain = join(parent, "plain"); initGit(plain)
  exercise(plain, join(plain, ".git/hooks/pre-commit"))
  const relative = join(parent, "relative"); initGit(relative); ok(git(relative, "config", "core.hooksPath", "custom hooks"))
  exercise(relative, join(relative, "custom hooks/pre-commit"))
  assert.equal(existsSync(join(relative, ".git/hooks/pre-commit")), false); assert.equal(existsSync(join(relative, ".git/hooks/commit-msg")), false)
  const absolute = join(parent, "absolute"), external = join(parent, "external-hooks"); initGit(absolute); ok(git(absolute, "config", "core.hooksPath", external))
  exercise(absolute, join(external, "pre-commit")); assert.equal(existsSync(join(absolute, ".git/hooks/pre-commit")), false); assert.equal(existsSync(join(absolute, ".git/hooks/commit-msg")), false)
  const repo = join(parent, "main"), worktree = join(parent, "linked"); initGit(repo)
  writeFileSync(join(repo, "seed.txt"), "seed\n"); ok(git(repo, "add", "seed.txt")); ok(git(repo, "commit", "--no-verify", "-m", "seed"))
  ok(git(repo, "worktree", "add", "--detach", worktree, "HEAD"))
  exercise(worktree, join(repo, ".git/hooks/pre-commit"))
  assert.ok(readFileSync(join(worktree, ".git"), "utf8").startsWith("gitdir:"))
  const broken = join(parent, "broken"); mkdirSync(broken); writeFileSync(join(broken, ".git"), "not a gitdir\n")
  const packageFile = join(broken, "package.json"), packageBytes = '{"name":"untouched"}\n'; writeFileSync(packageFile, packageBytes)
  const refusal = install(broken); assert.equal(refusal.status, 2); assert.match(refusal.stderr, /git (?:rev-parse|hooks path lookup) failed/); assert.equal(readFileSync(packageFile, "utf8"), packageBytes)
  if (process.platform !== "win32") {
    const linked = join(parent, "linked-hooks"), outside = join(parent, "outside"), unsafe = join(parent, "unsafe"); mkdirSync(outside); initGit(unsafe)
    symlinkSync(outside, linked); ok(git(unsafe, "config", "core.hooksPath", linked))
    const path = join(unsafe, "package.json"); writeFileSync(path, packageBytes)
    const blocked = install(unsafe); assert.equal(blocked.status, 2); assert.match(blocked.stderr, /symlink/); assert.equal(readFileSync(path, "utf8"), packageBytes)
    assert.equal(existsSync(join(outside, "pre-commit")), false); assert.equal(existsSync(join(outside, "commit-msg")), false)
  }
  console.log(`installer Git: default, relative/absolute hooksPath and linked worktree; ${process.platform === "win32" ? "commit execution skipped on Windows" : "POSIX commit execution checked"}`)
} finally { rmSync(parent, { recursive: true, force: true }) }
