#!/usr/bin/env node
import assert from "node:assert/strict"
import fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createMutationWorkspace } from "../../skill/scripts/src/layers/verify/mutation-workspace.mjs"

const parent = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "slop-mutation-dir-"))), root = join(parent, "root")
const originalOpen = fs.opendirSync, previousTmp = process.env.TMPDIR
fs.mkdirSync(root); fs.writeFileSync(join(root, "normal.js"), "const x = 1\n")
if (process.platform !== "win32") process.env.TMPDIR = parent
try {
  for (const mode of ["entries", "read", "unicode"]) {
    let reads = 0, closed = false
    fs.opendirSync = function (path, ...args) {
      if (path !== root) return originalOpen.call(this, path, ...args)
      assert.equal(args[0]?.encoding, "buffer")
      return {
        readSync() {
          reads++
          if (mode === "read") throw new Error("injected directory read failure")
          return { name: mode === "unicode" ? Buffer.from([0xff]) : Buffer.from(".git") }
        },
        closeSync() { closed = true },
      }
    }
    syncBuiltinESMExports()
    assert.throws(() => createMutationWorkspace(root), mode === "entries" ? /entry limit/ : mode === "read" ? /injected directory read failure/ : /non-UTF-8/)
    assert.equal(closed, true, `${mode}: directory handle must close`)
    assert.equal(reads, mode === "entries" ? 10001 : 1)
    if (process.platform !== "win32") assert.ok(!fs.readdirSync(parent).some((name) => name.startsWith("slop-mutation-")))
  }
  fs.opendirSync = originalOpen; syncBuiltinESMExports()
  const workspace = createMutationWorkspace(root)
  try { assert.equal(fs.readFileSync(join(workspace.seed, "normal.js"), "utf8"), "const x = 1\n") } finally { workspace.dispose() }
  console.log("mutation workspace: incremental bounded directory reads, errors, encoding and cleanup passed")
} finally {
  fs.opendirSync = originalOpen; syncBuiltinESMExports()
  if (previousTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previousTmp
  fs.rmSync(parent, { recursive: true, force: true })
}
