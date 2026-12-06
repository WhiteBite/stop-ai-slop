#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { EXCEPTION, matchesException } from "../../skill/scripts/check-coship-ci.mjs"

const snapshot = { ...EXCEPTION, clean: true }
assert.equal(matchesException(snapshot), true)
for (const [key, value] of [["pr", "12"], ["base", "other"], ["baseOid", "other"], ["nodeTree", "other"], ["nativeTree", "other"], ["regressionBlob", "other"], ["clean", false]]) {
  assert.equal(matchesException({ ...snapshot, [key]: value }), false, key)
}
const dir = realpathSync(mkdtempSync(join(tmpdir(), "slop-coship-ci-")))
const script = fileURLToPath(new URL("../../skill/scripts/check-coship-ci.mjs", import.meta.url))
const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
function run(command, args, extra = {}) { const r = spawnSync(command, args, { cwd: dir, env: { ...env, ...extra }, encoding: "utf8", timeout: 30000 }); assert.equal(r.error, undefined, r.error?.message); return r }
function git(...args) { const r = run("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args]); assert.equal(r.status, 0, r.stderr) }
try {
  git("init", "-q")
  mkdirSync(join(dir, "skill/scripts/src"), { recursive: true })
  mkdirSync(join(dir, "crates/slop-cli/src"), { recursive: true })
  writeFileSync(join(dir, "crates/slop-cli/src/main.rs"), "fn main() {}\n")
  mkdirSync(join(dir, "tests/baseline"), { recursive: true })
  writeFileSync(join(dir, "tests/baseline/coship-regression.mjs"), "// fixture\n")
  for (const name of ["detect", "baseline"]) writeFileSync(join(dir, `skill/scripts/src/${name}.mjs`), "old\n")
  git("add", "."); git("commit", "-qm", "base"); git("update-ref", "refs/remotes/origin/main", "HEAD")
  for (const name of ["detect", "baseline"]) writeFileSync(join(dir, `skill/scripts/src/${name}.mjs`), "new\n")
  git("add", "."); git("commit", "-qm", "change")
  let out = run(process.execPath, [script], { COSHIP_PR_NUMBER: "12", COSHIP_BASE_REF: "main" })
  assert.equal(out.status, 1, out.stdout + out.stderr); assert.match(out.stdout, /detector-semantics/)
  out = run(process.execPath, [script], { COSHIP_PR_NUMBER: "11", COSHIP_BASE_REF: "main" })
  assert.equal(out.status, 1, out.stdout + out.stderr)
  assert.match(out.stdout, /exception does not match/)
  out = run(process.execPath, [script], { COSHIP_PR_NUMBER: "0", COSHIP_BASE_REF: "main" })
  assert.equal(out.status, 2, out.stdout + out.stderr)
  console.log("co-ship CI exception: exact pin and ordinary gate fail-closed checks passed")
} finally { rmSync(dir, { recursive: true, force: true }) }
