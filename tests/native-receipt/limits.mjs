#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { closeSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { CLI_SKIPPED_SEGMENTS } from "../../skill/scripts/src/profiles.mjs"
import { computeReceiptDigest, hashWorkspaceTree } from "../../skill/scripts/src/layers/verify/receipt.mjs"

const parent = mkdtempSync(join(tmpdir(), "slop-native-limits-"))
const cli = resolve(process.argv[2] ?? "target/release/stop-ai-slop")
const nodeCli = fileURLToPath(new URL("../../skill/scripts/scan.mjs", import.meta.url))
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
function run(bin, cwd, ...args) {
  const result = spawnSync(bin, args, { cwd, env, encoding: "utf8", timeout: 120000 })
  assert.equal(result.error, undefined, result.error?.message); assert.equal(result.signal, null)
  return result
}
function record(root, excludePaths = []) {
  mkdirSync(join(root, ".stop-ai-slop"), { recursive: true })
  const tree = hashWorkspaceTree(root, excludePaths)
  const payload = { version: 1, cmd: "test fixture, not proof of execution", exitCode: 0, ...tree, createdAt: new Date().toISOString(), durationMs: 0, outputTail: [] }
  writeFileSync(join(root, ".stop-ai-slop", "receipt.json"), JSON.stringify({ ...payload, receiptHash: computeReceiptDigest(payload) }))
}
const check = (root) => run(cli, root, "--check-receipt")
const nodeCheck = (root) => run(process.execPath, root, nodeCli, "--check-receipt")
// The native receipt walk must skip exactly the Node RECEIPT_SKIP_DIRS segments.
const receiptSrc = readFileSync(fileURLToPath(new URL("../../skill/scripts/src/layers/verify/receipt.mjs", import.meta.url)), "utf8")
const skipDecl = receiptSrc.match(/const RECEIPT_SKIP_DIRS = new Set\(\[\.\.\.CLI_SKIPPED_SEGMENTS,([^\]]*)\]\)/)
assert.ok(skipDecl, "RECEIPT_SKIP_DIRS declaration not found")
const nodeSkip = new Set(CLI_SKIPPED_SEGMENTS)
for (const m of skipDecl[1].matchAll(/"([^"]+)"/g)) nodeSkip.add(m[1])
const rustSrc = readFileSync(fileURLToPath(new URL("../../crates/slop-cli/src/receipt.rs", import.meta.url)), "utf8")
const rustSkipDecl = rustSrc.match(/const SKIP: &\[&str\] = &\[([^\]]*)\]/)
assert.ok(rustSkipDecl, "native SKIP table not found")
const rustSkip = new Set([...rustSkipDecl[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]))
assert.deepEqual([...rustSkip].sort(), [...nodeSkip].sort())
try {
  const depthRoot = join(parent, "depth"); mkdirSync(depthRoot)
  let last = depthRoot
  for (let i = 0; i < 64; i++) { last = join(last, "d"); mkdirSync(last) }
  writeFileSync(join(last, "file"), "ok")
  record(depthRoot)
  assert.equal(check(depthRoot).status, 0); assert.equal(nodeCheck(depthRoot).status, 0)
  const excess = join(last, "d"); mkdirSync(excess)
  let out = check(depthRoot); assert.equal(out.status, 2); assert.match(out.stderr, /depth limit/)
  assert.equal(nodeCheck(depthRoot).status, 1)
  if (process.platform !== "win32") {
    const receipt = join(depthRoot, ".stop-ai-slop", "receipt.json")
    out = run(cli, depthRoot, "--verify", "--cmd", "exit 0")
    assert.equal(out.status, 2); assert.equal(JSON.parse(readFileSync(receipt, "utf8")).version, 0)
    rmSync(excess, { recursive: true })
    assert.equal(check(depthRoot).status, 1, "preflight refusal must leave the old receipt invalid")
    out = run(cli, depthRoot, "--verify", "--cmd", "mkdir " + "d/".repeat(65))
    assert.equal(out.status, 2); assert.match(out.stderr, /depth limit/)
    assert.equal(JSON.parse(readFileSync(receipt, "utf8")).version, 0)
  }
  const countRoot = join(parent, "count"); mkdirSync(countRoot)
  writeFileSync(join(countRoot, ".stop-ai-slop.yaml"), "excludePaths:\n  - excess\n")
  for (let i = 0; i < 9998; i++) writeFileSync(join(countRoot, String(i).padStart(5, "0")), "")
  record(countRoot, ["excess"])
  assert.equal(check(countRoot).status, 0); assert.equal(nodeCheck(countRoot).status, 0)
  writeFileSync(join(countRoot, "excess"), "")
  out = check(countRoot); assert.equal(out.status, 2); assert.match(out.stderr, /entry limit/)
  assert.equal(nodeCheck(countRoot).status, 1)
  const sizeRoot = join(parent, "size"); mkdirSync(sizeRoot)
  const config = "excludePaths:\n  - ignored\n"
  writeFileSync(join(sizeRoot, ".stop-ai-slop.yaml"), config)
  mkdirSync(join(sizeRoot, "ignored")); writeFileSync(join(sizeRoot, "ignored", "data"), Buffer.alloc(4096))
  for (let i = 0; i < 64; i++) {
    const fd = openSync(join(sizeRoot, String(i).padStart(2, "0")), "w")
    try { ftruncateSync(fd, 4 * 1024 * 1024 - (i === 63 ? Buffer.byteLength(config) : 0)) } finally { closeSync(fd) }
  }
  record(sizeRoot, ["ignored"])
  assert.equal(check(sizeRoot).status, 0); assert.equal(nodeCheck(sizeRoot).status, 0)
  writeFileSync(join(sizeRoot, "zz-excess"), "x")
  out = check(sizeRoot); assert.equal(out.status, 2); assert.match(out.stderr, /256 MiB receipt size limit/)
  assert.equal(nodeCheck(sizeRoot).status, 1)
  console.log("native receipt: Node-compatible depth, entries and total-size limits passed")
} finally { rmSync(parent, { recursive: true, force: true }) }
