#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { verifyUpstream } from "../../skill/scripts/rust/check-node-zlib-upstream.mjs"

const dir = realpathSync(mkdtempSync(join(tmpdir(), "slop-zlib-origin-"))), repo = join(dir, "node"), local = join(dir, "local")
mkdirSync(join(repo, "deps/zlib/contrib"), { recursive: true }); mkdirSync(join(local, "contrib"), { recursive: true })
const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
function git(...args) {
  const out = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: repo, env, encoding: "utf8", timeout: 30000 })
  assert.equal(out.error, undefined, out.error?.message); assert.equal(out.status, 0, out.stderr)
  return out.stdout.trim()
}
try {
  git("init", "-q")
  for (const [name, content] of [["a.c", "first\n"], ["contrib/b.h", "second\n"]]) {
    writeFileSync(join(repo, "deps/zlib", name), content); writeFileSync(join(local, name), content)
  }
  git("add", "."); git("commit", "-qm", "fixture")
  const sha = git("rev-parse", "HEAD"), files = ["a.c", "contrib/b.h", "CHROMIUM-LICENSE"]
  assert.equal(verifyUpstream(repo, local, sha, files), 2)
  writeFileSync(join(repo, "deps/zlib/a.c"), "modified working tree\n")
  assert.equal(verifyUpstream(repo, local, sha, files), 2, "reference must be Git object, not working tree")
  writeFileSync(join(local, "a.c"), "tampered\n")
  assert.throws(() => verifyUpstream(repo, local, sha, files), /upstream source mismatch/)
  writeFileSync(join(local, "a.c"), "first\n")
  assert.throws(() => verifyUpstream(repo, local, sha, ["../escape"]), /invalid upstream source path/)
  assert.throws(() => verifyUpstream(repo, local, "no-commit", files), /invalid upstream commit/)
  assert.throws(() => verifyUpstream(repo, local, sha, ["missing.c"]), /upstream Git failed/)
  assert.throws(() => verifyUpstream(repo, local, sha, ["CHROMIUM-LICENSE"]), /no upstream source files/)
  console.log("node-zlib upstream: pinned Git objects, checkout isolation, corruption and invalid paths tested")
} finally { rmSync(dir, { recursive: true, force: true }) }
