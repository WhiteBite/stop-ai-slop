#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { checkReceipt, hashWorkspaceTree, runVerifyCommand } from "../../skill/scripts/src/layers/verify/receipt.mjs"

const parent = mkdtempSync(join(tmpdir(), "slop-receipt-limits-"))
const cli = fileURLToPath(new URL("../../skill/scripts/scan.mjs", import.meta.url))
const quote = (path) => process.platform === "win32" ? `"${path}"` : `'${path.replaceAll("'", "'\\''")}'`
const command = `${quote(process.execPath)} -e ${quote("process.exit(0)")}`
const depthRoot = join(parent, "depth")
const countRoot = join(parent, "count")
const sizeRoot = join(parent, "size")
try {
  mkdirSync(depthRoot); mkdirSync(countRoot); mkdirSync(sizeRoot)
  let deepest = depthRoot
  for (let i = 0; i < 64; i++) { deepest = join(deepest, "d"); mkdirSync(deepest) }
  writeFileSync(join(deepest, "file"), "ok")
  assert.equal(hashWorkspaceTree(depthRoot).fileCount, 1)
  await runVerifyCommand(command, depthRoot)
  assert.equal(checkReceipt(depthRoot).ok, true)
  const excessDir = join(deepest, "d")
  mkdirSync(excessDir)
  assert.throws(() => hashWorkspaceTree(depthRoot), /depth limit \(64\)/)
  assert.equal(checkReceipt(depthRoot).ok, false)
  await assert.rejects(() => runVerifyCommand(command, depthRoot), /depth limit/)
  assert.equal(JSON.parse(readFileSync(join(depthRoot, ".stop-ai-slop", "receipt.json"), "utf8")).version, 0)
  const out = spawnSync(process.execPath, [cli, "--verify", "--cmd", command], { cwd: depthRoot, encoding: "utf8", timeout: 30000 })
  assert.equal(out.status, 2); assert.match(out.stderr, /depth limit/)
  assert.doesNotThrow(() => hashWorkspaceTree(depthRoot, ["d"]))
  rmSync(excessDir, { recursive: true })
  const addDir = `${quote(process.execPath)} -e ${quote("require('fs').mkdirSync('d/'.repeat(65))")}`
  await assert.rejects(() => runVerifyCommand(addDir, depthRoot), /depth limit/)
  assert.equal(JSON.parse(readFileSync(join(depthRoot, ".stop-ai-slop", "receipt.json"), "utf8")).version, 0)
  assert.ok(existsSync(excessDir))
  for (let i = 0; i < 10000; i++) writeFileSync(join(countRoot, String(i).padStart(5, "0")), "")
  assert.equal(hashWorkspaceTree(countRoot).fileCount, 10000)
  writeFileSync(join(countRoot, "excess"), "")
  assert.throws(() => hashWorkspaceTree(countRoot), /entry limit \(10000\)/)
  assert.throws(() => hashWorkspaceTree(countRoot, ["excess"]), /entry limit/, "directory entries count even when excluded")
  const ignored = join(sizeRoot, "node_modules")
  mkdirSync(ignored)
  writeFileSync(join(ignored, "ignored"), "ignored")
  for (let i = 0; i < 64; i++) {
    const fd = openSync(join(sizeRoot, String(i).padStart(2, "0")), "w")
    try { ftruncateSync(fd, 4 * 1024 * 1024) } finally { closeSync(fd) }
  }
  assert.equal(hashWorkspaceTree(sizeRoot).fileCount, 64)
  writeFileSync(join(sizeRoot, "zz-excess"), "x")
  assert.throws(() => hashWorkspaceTree(sizeRoot), /256 MiB receipt size limit/)
  assert.equal(hashWorkspaceTree(sizeRoot, ["zz-excess"]).fileCount, 64)
  console.log("Node receipt: depth, entry count and total-content boundaries fail closed")
} finally { rmSync(parent, { recursive: true, force: true }) }
