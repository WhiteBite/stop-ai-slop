#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, linkSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

const parent = mkdtempSync(join(tmpdir(), "slop-doctor-stability-")), home = join(parent, "home")
mkdirSync(home)
const cli = resolve("skill/scripts/scan.mjs"), env = { ...process.env, HOME: home, USERPROFILE: home, STOP_AI_SLOP_LANG: "en" }
const hooks = [".codex/hooks.json", ".devin/hooks.v1.json", ".github/hooks/stop-ai-slop.json", ".claude/settings.json"]
const files = ["package.json", ".git/hooks/pre-commit", ".git/hooks/commit-msg", ...hooks]
function run(root, args) { return spawnSync(process.execPath, [cli, ...args], { cwd: root, env, encoding: "utf8", timeout: 30000 }) }
function put(root, rel, data) { const file = join(root, rel); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, data); return file }
function project(name) {
  const root = join(parent, name); mkdirSync(root)
  const git = spawnSync("git", ["init", "-q"], { cwd: root, env, encoding: "utf8" }); assert.equal(git.status, 0, git.stderr)
  put(root, "package.json", '{"name":"fixture"}\n')
  assert.equal(run(root, ["--install"]).status, 0)
  assert.equal(run(root, ["--install-hooks", "--epistemic"]).status, 0)
  const healthy = run(root, ["--doctor"]); assert.equal(healthy.status, 0, healthy.stdout + healthy.stderr)
  return root
}
function gitHookExpectation(rel) { return new RegExp(`cannot parse.*${rel.endsWith("commit-msg") ? "commit-msg" : "pre-commit"}`) }
function diagnose(root, rel, expected) {
  const result = run(root, ["--doctor"])
  assert.equal(result.error, undefined, `${rel}: ${result.error?.message}`)
  assert.equal(result.status, 1, `${rel}: ${result.stdout} ${result.stderr}`)
  assert.match(result.stdout, expected)
}
try {
  for (const [i, rel] of files.entries()) {
    const root = project(`large-${i}`), target = put(root, rel, "x".repeat(4 * 1024 * 1024 + 1))
    diagnose(root, rel, rel === "package.json" ? /package.json: cannot safely read.*exceeds/ : rel.startsWith(".git/") ? gitHookExpectation(rel) : /cannot read.*exceeds/)
    assert.equal(readFileSync(target).length, 4 * 1024 * 1024 + 1)
    const utf = project(`utf-${i}`), bad = Buffer.from([0x7b, 0xff, 0x7d]), file = put(utf, rel, bad)
    diagnose(utf, rel, rel === "package.json" ? /cannot safely read.*UTF-8/ : rel.startsWith(".git/") ? gitHookExpectation(rel) : /cannot read.*UTF-8/)
    assert.deepEqual(readFileSync(file), bad)
  }
  for (const [i, rel] of ["package.json", ...hooks].entries()) {
    const root = project(`duplicate-${i}`), text = '{"x":1,"\\u0078":2}'
    const file = put(root, rel, text); diagnose(root, rel, rel === "package.json" ? /ambiguous JSON/ : /invalid JSON/)
    assert.equal(readFileSync(file, "utf8"), text)
  }
  const ambiguous = project("markers"), hook = join(ambiguous, ".git/hooks/pre-commit")
  const block = readFileSync(hook, "utf8"); writeFileSync(hook, block + block)
  diagnose(ambiguous, ".git/hooks/pre-commit", /cannot parse.*pre-commit/); assert.equal(readFileSync(hook, "utf8"), block + block)
  if (process.platform !== "win32") for (const [i, rel] of files.entries()) for (const kind of ["fifo", "symlink", "hardlink", "directory"]) {
    const root = project(`type-${i}-${kind}`), target = join(root, rel), outside = join(root, "outside")
    rmSync(target); writeFileSync(outside, "outside")
    if (kind === "fifo") assert.equal(spawnSync("mkfifo", [target]).status, 0)
    else if (kind === "symlink") symlinkSync(outside, target)
    else if (kind === "hardlink") linkSync(outside, target)
    else mkdirSync(target)
    diagnose(root, rel, rel === "package.json" ? /cannot safely read/ : rel.startsWith(".git/") ? gitHookExpectation(rel) : /cannot read/)
    assert.equal(readFileSync(outside, "utf8"), "outside")
  }
  const pathRoot = project("terminal"), unsafe = '/missing/\x1b[31m/stop-ai-slop/skill/scripts/scan.mjs'
  put(pathRoot, hooks[0], JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ command: `node "${unsafe}" --pre-tool` }] }] } }))
  const output = run(pathRoot, ["--doctor"]); assert.equal(output.status, 1); assert.doesNotMatch(output.stdout, /\x1b/)
  const boundary = project("boundary"), packagePath = join(boundary, "package.json")
  const config = JSON.parse(readFileSync(packagePath, "utf8")), initial = JSON.stringify({ ...config, padding: "" })
  config.padding = "a".repeat(4 * 1024 * 1024 - Buffer.byteLength(initial))
  const max = JSON.stringify(config); assert.equal(Buffer.byteLength(max), 4 * 1024 * 1024)
  writeFileSync(packagePath, max); assert.equal(run(boundary, ["--doctor"]).status, 0); assert.equal(readFileSync(packagePath, "utf8"), max)
  console.log("doctor: bounded installer-surface reads, ambiguity, special files and diagnostic sanitization passed")
} finally { rmSync(parent, { recursive: true, force: true }) }
