#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, realpathSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
const bin = resolve(process.argv[2] ?? "target/debug/stop-ai-slop"), dir = realpathSync(mkdtempSync(join(tmpdir(), "slop-mutation-diff-")))
const root = join(dir, "repo"); mkdirSync(root)
const env = { ...process.env, TMPDIR: dir, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_AUTHOR_NAME: "tester", GIT_AUTHOR_EMAIL: "test@example.invalid", GIT_COMMITTER_NAME: "tester", GIT_COMMITTER_EMAIL: "test@example.invalid" }
for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[k]
function git(...args) { const p = spawnSync("git", args, { cwd: root, env, encoding: "utf8" }); assert.equal(p.status, 0, p.stderr); return p.stdout }
function run(...args) { const p = spawnSync(bin, args, { cwd: root, env, encoding: "utf8", timeout: 30000 }); assert.equal(p.error, undefined, p.error?.message); assert.equal(p.signal, null); return p }
function plan(...args) { const p = run("--mutation-plan", "--format", "json", ...args); assert.equal(p.status, 0, p.stderr); return JSON.parse(p.stdout) }
try {
  assert.equal(run("--mutation-plan", "--staged").status, 2)
  git("init", "-q"); git("config", "core.autocrlf", "false")
  writeFileSync(join(root, "a.js"), "const x = a === b;\nconst y = 1;\nconst z = a !== b;\n")
  git("add", "a.js"); git("commit", "-qm", "initial")
  writeFileSync(join(root, "a.js"), "const x = a === b;\nconst y = flag && value;\nconst z = a !== b;\n")
  git("add", "a.js")
  for (const args of [["--staged"], ["--diff", "HEAD"], ["--diff=HEAD"]]) {
    const cases = plan(...args); assert.deepEqual(cases.map((m) => [m.lineNo, m.op]), [[2, "and-to-or"]])
  }
  assert.deepEqual(JSON.parse(run("--staged", "--mutation-plan", "--format", "json").stdout), plan("--staged"))
  const mutationCmd = process.platform === "win32" ? 'findstr /C:"&&" a.js >nul' : "grep -q '&&' a.js"
  const res = run("--staged", "--mutate", "--test-cmd", mutationCmd)
  assert.equal(res.status, 0, res.stderr); assert.match(res.stdout, /killed 1\/1/)
  writeFileSync(join(root, "a.js"), "const x = a === b;\nconst y = flag && value;\nconst z = changed !== b;\n")
  let out = run("--mutation-plan", "--staged"); assert.equal(out.status, 2); assert.match(out.stderr, /differs from staged/)
  assert.deepEqual(plan("--diff", "HEAD").map((m) => m.lineNo), [2, 3])
  for (const args of [["--mutation-plan", "--staged", "--diff", "HEAD"], ["--mutation-plan", "--staged", "a.js"], ["--mutation-plan", "--diff=--help"], ["--mutation-plan", "--diff", "nonexistent-ref"], ["--mutation-plan", "--diff", "HEAD..HEAD"]]) assert.equal(run(...args).status, 2, args.join(" "))
  writeFileSync(join(root, "a.js"), "const x = a === b;\nconst y = flag && value;\nconst z = a !== b;\n")
  writeFileSync(join(root, "sp ace.js"), "if (x >= y) return true;\n"); git("add", "sp ace.js")
  assert.ok(plan("--staged").some((m) => m.rel === "sp ace.js"))
  writeFileSync(join(root, ".stop-ai-slop.yaml"), "excludePaths:\n  - sp ace.js\n")
  assert.ok(!plan("--staged").some((m) => m.rel === "sp ace.js"))
  mkdirSync(join(root, ".git", "info"), { recursive: true })
  writeFileSync(join(root, ".git", "info", "attributes"), "guard.js -diff\n")
  writeFileSync(join(root, "guard.js"), "if (x >= y) return true;\n"); git("add", "guard.js")
  assert.ok(plan("--staged").some((m) => m.rel === "guard.js"), "text hidden by -diff remains mutable")
  const oid = git("hash-object", "-w", "a.js").trim()
  const index = spawnSync("git", ["update-index", "--index-info"], { cwd: root, env, encoding: "utf8", input: `100644 ${oid} 1\tconflict.js\n100644 ${oid} 2\tconflict.js\n100644 ${oid} 3\tconflict.js\n` })
  assert.equal(index.status, 0, index.stderr)
  out = run("--mutation-plan", "--staged"); assert.equal(out.status, 2); assert.match(out.stderr, /unmerged/)
  console.log("native mutation diff: changed lines, staged mismatch, flags, exclusions and Git errors passed")
} finally { rmSync(dir, { recursive: true, force: true }) }
