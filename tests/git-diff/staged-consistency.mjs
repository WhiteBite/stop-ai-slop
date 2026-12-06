#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { initGit, isolateGitEnvironment } from "../harness-install/git-fixture.mjs"
isolateGitEnvironment(); process.env.STOP_AI_SLOP_LANG = "en"
const root = mkdtempSync(join(tmpdir(), "slop-staged-consistency-")), cli = resolve("skill/scripts/scan.mjs"), coship = resolve("skill/scripts/check-coship.mjs")
function git(...args) { const r = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { cwd: root, encoding: "utf8", timeout: 10000 }); assert.equal(r.status, 0, r.stderr); return r.stdout }
function run(file, ...args) { const r = spawnSync(process.execPath, [file, ...args], { cwd: root, encoding: "utf8", timeout: 30000 }); assert.equal(r.error, undefined, r.error?.message); return r }
try {
  initGit(root); const name = process.platform === "win32" ? "a space.ts" : "a\nspace.ts", path = join(root, name)
  writeFileSync(path, "const x = 0\n"); git("add", "--", name); git("commit", "-qm", "base")
  const staged = "const x = 0\n// alpha beta\n// gamma delta\ntry { f() } catch (e) {}\n"
  writeFileSync(path, staged); git("add", "--", name)
  for (const args of [["--staged"], ["--integrity", "--staged"], ["--harness", "--staged"]]) assert.equal(run(cli, ...args).status, 1, args.join(" "))
  for (const contents of ["// @generated\nconst x = 0\n", "const x = 0\n", "\0binary\n"]) {
    writeFileSync(path, contents)
    for (const args of [["--staged"], ["--integrity", "--staged"], ["--harness", "--staged"], ["--arch", "--staged"]]) {
      const r = run(cli, ...args); assert.equal(r.status, 2, `${args}: ${r.stdout} ${r.stderr}`); assert.match(r.stderr, /differs from staged/)
    }
  }
  assert.equal(run(coship, "--staged").status, 0)
  git("update-index", "--assume-unchanged", "--", name)
  assert.equal(run(cli, "--staged").status, 2)
  git("update-index", "--no-assume-unchanged", "--", name)
  rmSync(path); const missing = run(cli, "--staged"); assert.equal(missing.status, 2); assert.match(missing.stderr, /ENOENT/)
  writeFileSync(path, staged); assert.equal(run(cli, "--staged").status, 1)
  const oid = git("hash-object", "-w", "--", name).trim()
  const conflict = spawnSync("git", ["update-index", "--index-info"], { cwd: root, encoding: "utf8", input: `100644 ${oid} 1\tconflict.ts\n100644 ${oid} 2\tconflict.ts\n100644 ${oid} 3\tconflict.ts\n` })
  assert.equal(conflict.status, 0, conflict.stderr)
  for (const [file, args] of [[cli, ["--staged"]], [cli, ["--harness", "--staged"]], [coship, ["--staged"]], [cli, ["--diff", "HEAD"]], [cli, ["--harness", "--diff", "HEAD"]], [coship, ["--diff", "HEAD"]]]) {
    const r = run(file, ...args); assert.equal(r.status, 2, r.stdout + r.stderr); assert.match(r.stderr, /unmerged/)
  }
  console.log("staged consistency: byte-exact index/worktree context refusal across Node modes passed")
} finally { rmSync(root, { recursive: true, force: true }) }

const shaRoot = mkdtempSync(join(tmpdir(), "slop-staged-sha256-"))
try {
  const init = spawnSync("git", ["-c", "init.templateDir=", "init", "-q", "--object-format=sha256", shaRoot], { encoding: "utf8", timeout: 10000 })
  if (init.status === 0) {
    const g = (...args) => { const r = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { cwd: shaRoot, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr) }
    const path = join(shaRoot, "x.ts"); writeFileSync(path, "const x = 1\n"); g("add", "x.ts"); g("commit", "-qm", "base")
    writeFileSync(path, "// alpha beta\n// gamma delta\n"); g("add", "x.ts")
    let r = spawnSync(process.execPath, [cli, "--staged"], { cwd: shaRoot, encoding: "utf8" }); assert.equal(r.status, 1, r.stderr)
    writeFileSync(path, "changed\n"); r = spawnSync(process.execPath, [cli, "--staged"], { cwd: shaRoot, encoding: "utf8" }); assert.equal(r.status, 2, r.stderr)
    console.log("SHA-256 Git index checked")
  } else console.log("SHA-256 Git index test skipped: Git init unsupported")
} finally { rmSync(shaRoot, { recursive: true, force: true }) }
