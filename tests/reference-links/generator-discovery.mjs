#!/usr/bin/env node
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { discoverGenerators, missingGeneratorChecks } from "../../skill/scripts/check-generator-ci.mjs"
import { initGit, isolateGitEnvironment } from "../harness-install/git-fixture.mjs"
isolateGitEnvironment()
const root = mkdtempSync(join(tmpdir(), "slop-generator-discovery-"))
function git(...args) { const r = spawnSync("git", args, { cwd: root, encoding: "utf8", timeout: 10000 }); assert.equal(r.status, 0, r.stderr) }
try {
  initGit(root)
  for (const dir of ["one", "other/deep", "node_modules/lib"]) mkdirSync(join(root, dir), { recursive: true })
  writeFileSync(join(root, ".gitignore"), "node_modules/\n")
  for (const file of ["one/gen-a.mjs", "other/deep/gen-b.mjs", "other/deep/not-generator.mjs", "node_modules/lib/gen-ignored.mjs"]) writeFileSync(join(root, file), "export {}\n")
  git("add", "one/gen-a.mjs", ".gitignore")
  const found = discoverGenerators(root)
  assert.deepEqual(found, ["one/gen-a.mjs", "other/deep/gen-b.mjs"])
  assert.deepEqual(missingGeneratorChecks(found, "- run: node one/gen-a.mjs --check\n"), ["other/deep/gen-b.mjs"])
  writeFileSync(join(root, "other/deep/gen bad.mjs"), "export {}\n")
  assert.deepEqual(discoverGenerators(root), found)
  writeFileSync(join(root, "other/deep/gen-unsafe name.mjs"), "export {}\n")
  assert.throws(() => discoverGenerators(root), /unsafe generator path/); rmSync(join(root, "other/deep/gen-unsafe name.mjs"))
  if (process.platform !== "win32") {
    symlinkSync("../../one/gen-a.mjs", join(root, "other/deep/gen-link.mjs"))
    assert.throws(() => discoverGenerators(root), /regular file/); rmSync(join(root, "other/deep/gen-link.mjs"))
  }
  console.log("generator discovery: tracked, untracked, nested, ignored and unsafe candidates passed")
} finally { rmSync(root, { recursive: true, force: true }) }
