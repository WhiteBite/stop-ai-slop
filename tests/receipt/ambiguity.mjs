#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"
import { checkReceipt, computeReceiptDigest } from "../../skill/scripts/src/layers/verify/receipt.mjs"
const native = resolve(process.argv[2] ?? "target/release/stop-ai-slop"), scanner = resolve("skill/scripts/scan.mjs"), root = mkdtempSync(join(tmpdir(), "slop-receipt-json-"))
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
function run(command, args, input) { const r = spawnSync(command, args, { cwd: root, env, input, encoding: "utf8", timeout: 20000 }); assert.equal(r.error, undefined, r.error?.message); assert.equal(r.signal, null); return r }
try {
  writeFileSync(join(root, "source.ts"), "const x = 1\n")
  const verify = run(process.execPath, [scanner, "--verify", "--cmd", "node -e \"process.exit(0)\""])
  assert.equal(verify.status, 0, verify.stderr)
  const path = join(root, ".stop-ai-slop", "receipt.json"), valid = JSON.parse(readFileSync(path, "utf8"))
  const claim = JSON.stringify({ message: "all tests pass" })
  assert.equal(checkReceipt(root).ok, true); assert.equal(run(native, ["--check-receipt"]).status, 0)
  assert.equal(run(native, ["--stop-check-native"], claim).status, 0)
  const tail = JSON.stringify(valid).slice(1)
  const bad = [
    `{"version":1,${tail}`,
    `{"\\u0076ersion":1,${tail}`,
    `{"extra":{"a":1,"\\u0061":1},${tail}`,
    `{"extra":"\\u0000",${tail}`,
    `{"extra":${"[".repeat(65)}0${"]".repeat(65)},${tail}`,
    `{"extra":[${"0,".repeat(100000)}0],${tail}`,
    `{"extra":1e999,${tail}`,
  ]
  for (const text of bad) {
    writeFileSync(path, text)
    assert.equal(checkReceipt(root).ok, false)
    assert.equal(run(process.execPath, [scanner, "--check-receipt"]).status, 1)
    assert.equal(run(native, ["--check-receipt"]).status, 1)
    assert.equal(run(process.execPath, [scanner, "--stop-check"], claim).status, 1)
    assert.equal(run(native, ["--stop-check-native"], claim).status, 75)
  }
  const withDuration = { ...valid, durationMs: Number.MAX_SAFE_INTEGER }
  withDuration.receiptHash = computeReceiptDigest(withDuration); writeFileSync(path, JSON.stringify(withDuration))
  assert.equal(checkReceipt(root).ok, true); assert.equal(run(native, ["--check-receipt"]).status, 0)
  for (const [key, n] of [["durationMs", 9007199254740992], ["fileCount", 9007199254740992], ["exitCode", -9007199254740992]]) {
    const invalid = { ...valid, [key]: n }; invalid.receiptHash = computeReceiptDigest(invalid); writeFileSync(path, JSON.stringify(invalid))
    assert.equal(checkReceipt(root).ok, false, key); assert.equal(run(native, ["--check-receipt"]).status, 1, key)
  }
  writeFileSync(path, JSON.stringify(valid))
  assert.equal(checkReceipt(root).ok, true); assert.equal(run(native, ["--check-receipt"]).status, 0)
  console.log("receipt JSON: Node/native duplicate keys, Unicode, limits, integers and stop fail closed")
} finally { rmSync(root, { recursive: true, force: true }) }
