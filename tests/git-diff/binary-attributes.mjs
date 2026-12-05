#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { gitDiffRef, gitStagedDiff, parseUnifiedDiff } from "../../skill/scripts/src/runtime/git.mjs"
import { selectMutationChanges } from "../../skill/scripts/src/layers/verify/mutation-diff.mjs"
import { initGit, isolateGitEnvironment } from "../harness-install/git-fixture.mjs"
isolateGitEnvironment(); process.env.STOP_AI_SLOP_LANG = "en"
const root = mkdtempSync(join(tmpdir(), "slop-git-binary-attrs-")), cli = resolve("skill/scripts/scan.mjs"), coship = resolve("skill/scripts/check-coship.mjs")
function git(...args) { const r = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { cwd: root, encoding: "utf8", timeout: 10000 }); assert.equal(r.status, 0, r.stderr); return r.stdout }
function run(file, ...args) { const r = spawnSync(process.execPath, [file, ...args], { cwd: root, encoding: "utf8", timeout: 30000 }); assert.equal(r.error, undefined, r.error?.message); return r }
try {
  initGit(root); mkdirSync(join(root, "skill/scripts/src"), { recursive: true }); mkdirSync(join(root, "tests")); mkdirSync(join(root, ".husky"))
  for (const [name, text] of [["skill/scripts/src/markers.mjs", "const a = 1\n"], ["skill/scripts/src/baseline.mjs", "const b = 1\n"], ["tests/a.test.ts", "expect(value).toBe(1)\n"], ["a.ts", "const a = 1\n"], [".husky/pre-commit", "node scanner.mjs\n"]]) writeFileSync(join(root, name), text)
  git("add", "."); git("commit", "-qm", "base")
  mkdirSync(join(root, ".git/info"), { recursive: true })
  writeFileSync(join(root, ".git/info/attributes"), "*.ts -diff\n*.mjs -diff\n.husky/* -diff\n")
  writeFileSync(join(root, "a.ts"), "const a = 1\n// alpha beta\n// gamma delta\nconst b = a >= 1\n")
  writeFileSync(join(root, "skill/scripts/src/markers.mjs"), "const a = 2\n"); writeFileSync(join(root, "skill/scripts/src/baseline.mjs"), "const b = 2\n")
  git("rm", "tests/a.test.ts", ".husky/pre-commit")
  writeFileSync(join(root, "space[1].ts"), "const b = a <= 1\n")
  writeFileSync(join(root, "logo.png"), Buffer.from([0, 1, 2, 3, 255])); git("add", "-A")
  assert.match(git("diff", "--cached"), /Binary files/)
  for (const diff of [gitStagedDiff(root), gitDiffRef("HEAD", root)]) assert.ok(parseUnifiedDiff(diff).has("a.ts"))
  const selection = selectMutationChanges(root, { staged: true })
  assert.equal(selection.get("a.ts").at(-1).text, "const b = a >= 1")
  assert.equal(selection.get("space[1].ts")[0].text, "const b = a <= 1")
  for (const args of [["--staged"], ["--diff", "HEAD"]]) {
    let r = run(cli, ...args); assert.equal(r.status, 1, r.stderr); assert.match(r.stdout, /multi-line-comment/)
    r = run(cli, "--integrity", ...args); assert.equal(r.status, 1, r.stderr); assert.match(r.stdout, /integrity\/assert-drop/); assert.match(r.stdout, /integrity\/harness-tamper/)
    r = run(coship, ...args); assert.equal(r.status, 1, r.stderr); assert.match(r.stdout, /detector-semantics/)
  }
  writeFileSync(join(root, "a.ts"), Buffer.from([0, 1, 2, 3])); git("add", "a.ts")
  assert.throws(() => selectMutationChanges(root, { staged: true }), /binary data/)
  for (const read of [() => gitStagedDiff(root), () => gitDiffRef("HEAD", root)]) assert.throws(read, /binary data/)
  for (const [file, args] of [[cli, ["--staged"]], [cli, ["--diff", "HEAD"]], [cli, ["--harness", "--staged"]], [coship, ["--staged"]], [coship, ["--diff", "HEAD"]]]) {
    const r = run(file, ...args); assert.equal(r.status, 2, r.stdout + r.stderr); assert.match(r.stderr, /binary data/)
  }
  writeFileSync(join(root, "a.ts"), "const a = 1\n// alpha beta\n// gamma delta\nconst b = a >= 1\n"); git("add", "a.ts")
  for (let i = 0; i < 257; i++) writeFileSync(join(root, `bulk${i}.ts`), "const n = 1\n")
  git("add", "-A")
  assert.throws(() => gitStagedDiff(root), /binary source limit/)
  assert.equal(run(cli, "--staged").status, 2)
  console.log("Git binary attributes: text patches, deleted tests, coship and mutation selection passed")
} finally { rmSync(root, { recursive: true, force: true }) }
