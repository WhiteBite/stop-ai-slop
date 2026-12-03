#!/usr/bin/env node
import assert from "node:assert/strict"
import fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runMutationTest } from "../../skill/scripts/src/layers/verify/mutate.mjs"

const parent = fs.mkdtempSync(join(tmpdir(), "slop-mutation-stability-"))
const root = join(parent, "project")
const app = join(root, "app.js")
const originalReadDir = fs.readdirSync
const previousTmp = process.env.TMPDIR
fs.mkdirSync(root)
if (process.platform !== "win32") process.env.TMPDIR = parent
try {
  fs.writeFileSync(app, "const x = 1 === 1;\n")
  let changed = false
  fs.readdirSync = function (path, ...args) {
    if (!changed && String(path) === root) {
      changed = true
      fs.writeFileSync(app, "const x = 2 === 2;\n")
    }
    return originalReadDir.call(this, path, ...args)
  }
  syncBuiltinESMExports()
  await assert.rejects(() => runMutationTest(["app.js"], root, { testCmd: "exit 0" }), /source changed while preparing workspace/)
  assert.equal(changed, true)
  if (process.platform !== "win32") assert.ok(!originalReadDir(parent).some((name) => name.startsWith("slop-mutation-")))
  console.log("Node mutation snapshot: source drift rejected and temporary files removed")
} finally {
  fs.readdirSync = originalReadDir
  syncBuiltinESMExports()
  if (previousTmp === undefined) delete process.env.TMPDIR
  else process.env.TMPDIR = previousTmp
  fs.rmSync(parent, { recursive: true, force: true })
}
