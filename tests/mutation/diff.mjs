#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { runMutationTest } from "../../skill/scripts/src/layers/verify/mutate.mjs"
import { selectMutationChanges } from "../../skill/scripts/src/layers/verify/mutation-diff.mjs"

const dir = mkdtempSync(join(tmpdir(), "slop-node-mutation-diff-"))
const root = join(dir, "repo")
const cli = fileURLToPath(new URL("../../skill/scripts/scan.mjs", import.meta.url))
mkdirSync(root)
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_AUTHOR_NAME: "tester", GIT_AUTHOR_EMAIL: "test@example.invalid", GIT_COMMITTER_NAME: "tester", GIT_COMMITTER_EMAIL: "test@example.invalid" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
function git(...args) { const p = spawnSync("git", args, { cwd: root, env, encoding: "utf8" }); assert.equal(p.status, 0, p.stderr); return p.stdout }
const nodeCommand = process.platform === "win32" ? `"${process.execPath}"` : `'${process.execPath.replaceAll("'", "'\\''")}'`
function run(...args) { return spawnSync(process.execPath, [cli, "--mutate", "--test-cmd", `${nodeCommand} check.mjs`, ...args], { cwd: root, env, encoding: "utf8", timeout: 30000 }) }
try {
  assert.equal(run("--staged").status, 2)
  git("init", "-q"); git("config", "core.autocrlf", "false")
  const file = join(root, "a.js")
  const initial = "const x = a === b;\nconst y = 1;\nconst z = a !== b;\n"
  const changed = "const x = a === b;\nconst y = flag && value;\nconst z = a !== b;\n"
  writeFileSync(file, initial); git("add", "a.js"); git("commit", "-qm", "initial")
  writeFileSync(join(root, "check.mjs"), `import {readFileSync} from 'node:fs'; if (!readFileSync('a.js','utf8').includes('&&')) process.exit(1);\n`)
  let out = run("--staged"); assert.equal(out.status, 0, out.stderr); assert.match(out.stdout, /nothing to test/)
  writeFileSync(file, changed); git("add", "a.js")
  for (const args of [["--staged"], ["--diff", "HEAD"], ["--diff=HEAD"]]) {
    out = run(...args); assert.equal(out.status, 0, out.stderr); assert.match(out.stdout, /killed 1\/1/)
  }
  writeFileSync(file, changed.replace("const z = a", "const z = other"))
  out = run("--staged"); assert.equal(out.status, 2); assert.match(out.stderr, /differs from staged/)
  out = run("--diff", "HEAD"); assert.equal(out.status, 0, out.stderr); assert.match(out.stdout, /\/2/)
  for (const args of [["--staged", "--diff", "HEAD"], ["--staged", "a.js"], ["--diff", "HEAD..HEAD"], ["--diff", "nonexistent-ref"], ["--fix"], ["--verify", "--cmd", "echo ok"], ["--max-mutants", "1001"], ["--diff="], ["--cmd", "ignored"], ["--diff", "HEAD", "--diff", "HEAD"]]) assert.equal(run(...args).status, 2, args.join(" "))
  writeFileSync(file, changed)
  const special = "sp ace[1].js"
  writeFileSync(join(root, special), "const q = x >= y;\n"); git("add", special)
  if (process.platform !== "win32") {
    writeFileSync(join(root, "line\nbreak.js"), "const q = x <= y;\n")
    git("add", "line\nbreak.js")
  }
  const oldExternalDiff = process.env.GIT_EXTERNAL_DIFF
  process.env.GIT_EXTERNAL_DIFF = "nonexistent-diff-program"
  env.GIT_EXTERNAL_DIFF = "nonexistent-diff-program"
  git("config", "diff.spy.textconv", "nonexistent-textconv-program")
  writeFileSync(join(root, ".gitattributes"), "*.js diff=spy\n")
  let selection = selectMutationChanges(root, { staged: true })
  if (oldExternalDiff === undefined) delete process.env.GIT_EXTERNAL_DIFF
  else process.env.GIT_EXTERNAL_DIFF = oldExternalDiff
  if (process.platform !== "win32") assert.ok(selection.has("line\nbreak.js"))
  assert.ok(selection.has(special)); assert.deepEqual(selection.get(special).map((entry) => entry.lineNo), [1])
  selection = selectMutationChanges(root, { staged: true, excludePaths: [special, "line\nbreak.js"] })
  assert.ok(!selection.has(special))
  if (process.platform !== "win32") { git("reset", "-q", "HEAD", "--", "line\nbreak.js"); rmSync(join(root, "line\nbreak.js")) }
  writeFileSync(join(root, ".stop-ai-slop.yaml"), `excludePaths:\n  - ${special}\n`)
  out = run("--staged"); assert.equal(out.status, 0, out.stderr); assert.match(out.stdout, /killed 1\/1/)
  rmSync(join(root, ".stop-ai-slop.yaml"))
  const saved = selectMutationChanges(root, { staged: true })
  writeFileSync(file, changed.replace("flag && value", "flag || value"))
  await assert.rejects(() => runMutationTest([], root, { testCmd: "exit 0", selection: saved }), /differs from mutation diff/)
  writeFileSync(file, changed)
  const oid = git("hash-object", "-w", "a.js").trim()
  const conflict = spawnSync("git", ["update-index", "--index-info"], { cwd: root, env, encoding: "utf8", input: `100644 ${oid} 1\tconflict.js\n100644 ${oid} 2\tconflict.js\n100644 ${oid} 3\tconflict.js\n` })
  assert.equal(conflict.status, 0, conflict.stderr)
  out = run("--staged"); assert.equal(out.status, 2); assert.match(out.stderr, /unmerged/)
  console.log("Node mutation diff: empty scope, staged bytes, added lines, exclusions, paths and conflicts passed")
} finally { rmSync(dir, { recursive: true, force: true }) }
