#!/usr/bin/env node
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { checkReceipt, computeReceiptDigest, hashWorkspaceTree, runVerifyCommand } from "../../skill/scripts/src/layers/verify/receipt.mjs"
import { evaluateStopCheck } from "../../skill/scripts/src/layers/epistemic/checks.mjs"

const parent = mkdtempSync(join(tmpdir(), "slop-receipt-oversize-"))
const root = join(parent, "workspace")
const file = join(root, "big.bin")
const marker = join(parent, "command-ran")
const cli = fileURLToPath(new URL("../../skill/scripts/scan.mjs", import.meta.url))
const quote = (path) => process.platform === "win32" ? `"${path}"` : `'${path.replaceAll("'", "'\\''")}'`
const node = quote(process.execPath)
const command = `${node} -e ${quote("require('fs').writeFileSync(process.env.SLOP_TEST_MARKER,'ran')")}`
const previousMarker = process.env.SLOP_TEST_MARKER
const previousTarget = process.env.SLOP_TEST_TARGET
process.env.SLOP_TEST_MARKER = marker
process.env.SLOP_TEST_TARGET = file
const digest = (value) => createHash("sha256").update(value).digest("hex")
const receiptPath = join(root, ".stop-ai-slop", "receipt.json")
mkdirSync(root)
try {
  writeFileSync(file, Buffer.alloc(4 * 1024 * 1024, 0x61))
  const original = hashWorkspaceTree(root)
  assert.deepEqual(original, { treeHash: digest(`big.bin\0${digest(readFileSync(file))}\n`), fileCount: 1 })
  let result = await runVerifyCommand(`${node} -e "process.exit(0)"`, root)
  assert.equal(result.exitCode, 0); assert.equal(checkReceipt(root).ok, true)
  const fixedTime = new Date("2024-01-02T03:04:05.000Z")
  writeFileSync(file, Buffer.alloc(4 * 1024 * 1024 + 1, 0x61)); utimesSync(file, fixedTime, fixedTime)
  const info = statSync(file)
  const oldFingerprint = `size:${info.size}\0mtime:${Math.trunc(info.mtimeMs)}`
  const oldTree = digest(`big.bin\0${oldFingerprint}\n`)
  const oldPayload = { version: 1, cmd: "untrusted old run", exitCode: 0, treeHash: oldTree, fileCount: 1, createdAt: new Date().toISOString(), durationMs: 1, outputTail: [] }
  writeFileSync(receiptPath, JSON.stringify({ ...oldPayload, receiptHash: computeReceiptDigest(oldPayload) }))
  writeFileSync(file, Buffer.alloc(4 * 1024 * 1024 + 1, 0x62)); utimesSync(file, fixedTime, fixedTime)
  const changed = statSync(file)
  assert.equal(`size:${changed.size}\0mtime:${Math.trunc(changed.mtimeMs)}`, oldFingerprint, "old metadata surrogate would not detect changed content")
  assert.throws(() => hashWorkspaceTree(root), /exceeds 4 MiB: big\.bin/)
  const checked = checkReceipt(root)
  assert.equal(checked.ok, false); assert.match(checked.findings[0].reason, /exceeds 4 MiB/)
  assert.ok(evaluateStopCheck(JSON.stringify({ last_assistant_message: "All tests pass." }), root).findings.some((f) => f.rule === "epistemic/unverified-claim"))
  let out = spawnSync(process.execPath, [cli, "--check-receipt"], { cwd: root, encoding: "utf8", timeout: 30000 })
  assert.equal(out.status, 1); assert.match(out.stdout, /exceeds 4 MiB/)
  await assert.rejects(() => runVerifyCommand(command, root), /exceeds 4 MiB: big\.bin/)
  assert.equal(existsSync(marker), false, "preflight must happen before the command")
  assert.equal(JSON.parse(readFileSync(receiptPath, "utf8")).version, 0)
  out = spawnSync(process.execPath, [cli, "--verify", "--cmd", command], { cwd: root, encoding: "utf8", timeout: 30000 })
  assert.equal(out.status, 2); assert.match(out.stderr, /exceeds 4 MiB/); assert.equal(existsSync(marker), false)
  assert.equal(JSON.parse(readFileSync(receiptPath, "utf8")).version, 0)
  const emptyHash = hashWorkspaceTree(root, ["big.bin"])
  assert.deepEqual(emptyHash, { treeHash: digest(""), fileCount: 0 })
  result = await runVerifyCommand(command, root, { excludePaths: ["big.bin"] })
  assert.equal(result.exitCode, 0); assert.equal(existsSync(marker), true)
  assert.equal(checkReceipt(root, { excludePaths: ["big.bin"] }).ok, true)
  assert.equal(checkReceipt(root).ok, false, "excluded file is explicitly outside the evidence")
  rmSync(marker)
  const config = join(root, ".stop-ai-slop.yaml")
  writeFileSync(config, "excludePaths:\n  - big.bin\n")
  out = spawnSync(process.execPath, [cli, "--verify", "--cmd", command], { cwd: root, encoding: "utf8", timeout: 30000 })
  assert.equal(out.status, 0, out.stderr); assert.equal(existsSync(marker), true)
  out = spawnSync(process.execPath, [cli, "--check-receipt"], { cwd: root, encoding: "utf8", timeout: 30000 })
  assert.equal(out.status, 0, out.stderr)
  rmSync(config)
  writeFileSync(file, Buffer.alloc(4 * 1024 * 1024, 0x61))
  const grow = `${node} -e ${quote("require('fs').appendFileSync(process.env.SLOP_TEST_TARGET,Buffer.from([1]))")}`
  await assert.rejects(() => runVerifyCommand(grow, root), /exceeds 4 MiB: big\.bin/)
  assert.equal(statSync(file).size, 4 * 1024 * 1024 + 1)
  assert.equal(JSON.parse(readFileSync(receiptPath, "utf8")).version, 0, "post-command growth must not produce a receipt")
  console.log("Node receipt: full-content boundary, metadata surrogate rejection, preflight and exclusions passed")
} finally {
  if (previousMarker === undefined) delete process.env.SLOP_TEST_MARKER
  else process.env.SLOP_TEST_MARKER = previousMarker
  if (previousTarget === undefined) delete process.env.SLOP_TEST_TARGET
  else process.env.SLOP_TEST_TARGET = previousTarget
  rmSync(parent, { recursive: true, force: true })
}
