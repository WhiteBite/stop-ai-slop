#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { linkSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { preflightGitAttributeRoot, preflightGitAttributes } from "../../skill/scripts/src/gate/git-attributes-preflight.mjs"

const native = process.argv[2] ? resolve(process.argv[2]) : null
const nodeCli = resolve("skill/scripts/scan.mjs"), coship = resolve("skill/scripts/check-coship.mjs")
const root = mkdtempSync(join(tmpdir(), "slop-git-attrs-"))
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_AUTHOR_NAME: "test", GIT_AUTHOR_EMAIL: "test@example.invalid", GIT_COMMITTER_NAME: "test", GIT_COMMITTER_EMAIL: "test@example.invalid" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
function run(command, args, cwd = root) {
  const p = spawnSync(command, args, { cwd, env, encoding: "utf8", timeout: 8000, maxBuffer: 4 * 1024 * 1024 })
  assert.equal(p.error, undefined, p.error?.message); assert.equal(p.signal, null); return p
}
function git(...args) { const p = run("git", args); assert.equal(p.status, 0, p.stderr); return p.stdout }
function blocked() {
  const commands = [
    [process.execPath, [nodeCli, "--staged"]], [process.execPath, [nodeCli, "--diff", "HEAD"]],
    [process.execPath, [nodeCli, "--integrity", "--staged"]], [process.execPath, [nodeCli, "--harness", "--diff", "HEAD"]],
    [process.execPath, [coship, "--staged"]], [process.execPath, [coship, "--diff", "HEAD"]],
    [process.execPath, [nodeCli, "--mutate", "--test-cmd", "exit 0", "--staged"]],
    [process.execPath, [nodeCli, "--mutate", "--test-cmd", "exit 0", "--diff", "HEAD"]],
  ]
  if (native) commands.push(...[["--staged"], ["--diff", "HEAD"], ["--integrity", "--staged"], ["--harness", "--diff", "HEAD"], ["--mutation-plan", "--staged"], ["--mutation-plan", "--diff", "HEAD"]].map((args) => [native, args]))
  for (const [command, args] of commands) {
    const p = run(command, args)
    assert.equal(p.status, 2, `${command} ${args.join(" ")}: ${p.stdout} ${p.stderr}`)
    assert.match(p.stderr, /attributes|regular|single-link/i, `${command} ${args}: ${p.stderr}`)
  }
}
try {
  git("init", "-q"); git("config", "core.autocrlf", "false"); mkdirSync(join(root, "src")); mkdirSync(join(root, "src", "nested"))
  const file = join(root, "src/nested/a.js"), attr = join(root, "src/.gitattributes"), rootAttr = join(root, ".gitattributes")
  writeFileSync(file, "const x = 1\n"); git("add", ".")
  assert.equal(run(process.execPath, [nodeCli, "--staged"]).status, 0, "unborn Node repo")
  if (native) assert.equal(run(native, ["--staged"]).status, 0, "unborn native repo")
  git("commit", "-qm", "base")
  writeFileSync(file, "const x = a && b\n"); git("add", "src/nested/a.js")
  for (const input of [Buffer.from("bad"), Buffer.from([255, 0]), Buffer.from("../bad\0"), Buffer.from("a//b\0"), Buffer.from("a\0\0b\0"), Buffer.from("a/".repeat(129) + "b\0"), Buffer.from("x\0".repeat(100001)), Buffer.from(Array.from({ length: 10001 }, (_, i) => `dir-${i}/a.js\0`).join(""))]) {
    assert.throws(() => preflightGitAttributes(root, input))
  }
  preflightGitAttributeRoot(root); preflightGitAttributes(root, Buffer.from("src/nested/a.js\0"))
  writeFileSync(attr, "*.js text\n")
  assert.equal(run(process.execPath, [nodeCli, "--staged"]).status, 0)
  if (native) assert.equal(run(native, ["--staged"]).status, 0)
  rmSync(attr)
  writeFileSync(rootAttr, Buffer.alloc(4 * 1024 * 1024 + 1, 65)); blocked(); rmSync(rootAttr)
  if (process.platform !== "win32") {
    const external = join(root, "external-attributes"); writeFileSync(external, "*.js text\n")
    for (const path of [attr, rootAttr, join(root, ".git/info/attributes")]) {
      symlinkSync(external, path); blocked(); rmSync(path)
      linkSync(external, path); blocked(); rmSync(path)
      const fifo = run("mkfifo", [path]); assert.equal(fifo.status, 0, fifo.stderr)
      blocked(); rmSync(path)
    }
    const configured = join(root, "custom attributes"); git("config", "core.attributesfile", "custom attributes")
    symlinkSync(external, configured); blocked(); rmSync(configured)
    linkSync(external, configured); blocked(); rmSync(configured)
    assert.equal(run("mkfifo", [configured]).status, 0); blocked(); rmSync(configured)
    git("config", "--unset", "core.attributesfile")
    const xdg = join(root, "test-xdg"), xdgAttr = join(xdg, "git/attributes")
    mkdirSync(join(xdg, "git"), { recursive: true })
    env.XDG_CONFIG_HOME = xdg
    symlinkSync(external, xdgAttr); blocked(); rmSync(xdgAttr)
    linkSync(external, xdgAttr); blocked(); rmSync(xdgAttr)
    assert.equal(run("mkfifo", [xdgAttr]).status, 0); blocked(); rmSync(xdgAttr)
    delete env.XDG_CONFIG_HOME
    // Deleted paths also require their old directory's attribute check.
    git("rm", "-q", "-f", "src/nested/a.js")
    mkdirSync(join(root, "src"), { recursive: true })
    assert.equal(run("mkfifo", [attr]).status, 0)
    for (const [exe, args] of [[process.execPath, [nodeCli, "--staged"]], [process.execPath, [coship, "--diff", "HEAD"]], ...(native ? [[native, ["--diff", "HEAD"]], [native, ["--integrity", "--staged"]]] : [])]) {
      const result = run(exe, args); assert.equal(result.status, 2, result.stderr); assert.match(result.stderr, /attributes|regular|single-link/i)
    }
    rmSync(attr)
    git("reset", "--hard", "-q", "HEAD")
    writeFileSync(join(root, "root.js"), "const x = 1\n"); git("add", "root.js")
    assert.equal(run("mkfifo", [attr]).status, 0)
    for (const [exe, args] of [[process.execPath, [nodeCli, "--staged"]], ...(native ? [[native, ["--staged"]]] : [])]) {
      const result = run(exe, args); assert.equal(result.status, 2, "unchanged tracked directories are conservatively checked")
    }
    rmSync(attr)
    mkdirSync(join(root, "newdir")); writeFileSync(join(root, "newdir/new.js"), "const x = 1\n"); git("add", "newdir/new.js")
    const newAttr = join(root, "newdir/.gitattributes"); assert.equal(run("mkfifo", [newAttr]).status, 0)
    for (const [exe, args] of [[process.execPath, [nodeCli, "--staged"]], ...(native ? [[native, ["--staged"]]] : [])]) {
      const result = run(exe, args); assert.equal(result.status, 2, "index-only directory must be checked")
    }
    rmSync(newAttr)
    const wt = join(root, "linked-worktree")
    git("worktree", "add", "-q", "--detach", wt, "HEAD")
    writeFileSync(join(wt, "src/nested/a.js"), "const changed = 1\n")
    const info = join(root, ".git/info/attributes"); assert.equal(run("mkfifo", [info]).status, 0)
    for (const [exe, args] of [[process.execPath, [nodeCli, "--diff", "HEAD"]], ...(native ? [[native, ["--diff", "HEAD"]]] : [])]) {
      const result = run(exe, args, wt); assert.equal(result.status, 2, `linked-worktree common info attributes: ${result.stderr}`)
    }
    rmSync(info)
  }
  console.log("Git diff attributes: bounded index/base paths, worktrees and static unsafe metadata preflight passed")
} finally { rmSync(root, { recursive: true, force: true }) }
