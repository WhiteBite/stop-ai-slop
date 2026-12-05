#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { gitStagedDiff, parseUnifiedDiff, diffHeaderPath } from "../../skill/scripts/src/runtime/git.mjs"
import { parseDiffChanges } from "../../skill/scripts/src/integrity/checks.mjs"
import { initGit, isolateGitEnvironment } from "../harness-install/git-fixture.mjs"

isolateGitEnvironment(); process.env.STOP_AI_SLOP_LANG = "en"
const root = mkdtempSync(join(tmpdir(), "slop-diff-paths-")), cli = resolve("skill/scripts/scan.mjs")
function git(...args) { const r = spawnSync("git", args, { cwd: root, encoding: "utf8", timeout: 10000 }); assert.equal(r.status, 0, r.stderr); return r }
try {
  initGit(root)
  const names = ["simple.ts", "space name.ts", " leading.ts", "café.ts", ...(process.platform === "win32" ? [] : ["tab\tname.ts", "new\nline.ts", 'quote"name.ts', "back\\name.ts"])]
  for (const name of names) writeFileSync(join(root, name), "// alpha beta\n// gamma delta\ntry { f() } catch (e) {}\n")
  git("add", "--", ...names)
  git("config", "diff.noprefix", "true")
  const diff = gitStagedDiff(root), gate = parseUnifiedDiff(diff), integrity = parseDiffChanges(diff)
  assert.deepEqual([...gate.keys()].sort(), [...names].sort()); assert.deepEqual([...integrity.keys()].sort(), [...names].sort())
  for (const name of names) { assert.equal(gate.get(name)[0].text, "// alpha beta"); assert.equal(integrity.get(name).added[2].lineNo, 3) }
  const out = spawnSync(process.execPath, [cli, "--integrity", "--staged", "--format", "json"], { cwd: root, encoding: "utf8", timeout: 30000 })
  assert.equal(out.error, undefined, out.error?.message); assert.equal(out.status, 1, out.stderr)
  const diagnostics = JSON.parse(out.stdout).diagnostics
  for (const name of names) assert.ok(diagnostics.some((d) => d.location.path === name.replaceAll("\\", "/") && d.ruleId === "integrity/empty-catch"), JSON.stringify(name))
  assert.equal(diffHeaderPath('b/ending-space.ts \t', 'b'), 'ending-space.ts ')
  assert.equal(diffHeaderPath('"b/\\303\\251.ts"', 'b'), 'é.ts')
  assert.equal(diffHeaderPath('"b/bell\\a.ts"', 'b'), `bell${String.fromCodePoint(7)}.ts`)
  for (const path of ['b/../evil.ts', 'b//evil.ts', '/absolute', '"b/broken', 'b/a\u0000.ts']) assert.throws(() => diffHeaderPath(path, 'b'))
  console.log("Git diff paths: real quoting, prefixes and Node gate/integrity parity passed")
} finally { rmSync(root, { recursive: true, force: true }) }
