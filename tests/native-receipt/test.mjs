#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, realpathSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { computeReceiptDigest, hashWorkspaceTree } from "../../skill/scripts/src/layers/verify/receipt.mjs"
const root = fileURLToPath(new URL("../..", import.meta.url)), native = resolve(process.argv[2] ?? "target/debug/stop-ai-slop")
const nodeCli = join(root, "skill/scripts/scan.mjs"), dir = realpathSync(mkdtempSync(join(tmpdir(), "slop-native-receipt-"))), workspace = join(dir, "workspace")
mkdirSync(workspace)
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
function run(bin, args, cwd = workspace) {
  const out = spawnSync(bin, args, { cwd, env, encoding: "utf8", timeout: 30000 })
  assert.equal(out.error, undefined, out.error?.message); assert.equal(out.signal, null)
  return out
}
const check = (...args) => run(native, ["--check-receipt", ...args])
const receiptPath = join(workspace, ".stop-ai-slop", "receipt.json")
function put(obj) { obj.receiptHash = computeReceiptDigest(obj); writeFileSync(receiptPath, JSON.stringify(obj, null, 2) + "\n") }
function receipt() { return JSON.parse(readFileSync(receiptPath, "utf8")) }
try {
  assert.equal(check().status, 1)
  writeFileSync(join(workspace, "alpha.txt"), "hello\n")
  writeFileSync(join(workspace, "😀.txt"), "unicode\n")
  writeFileSync(join(workspace, "\ue000.txt"), "sort\n")
  if (process.platform !== "win32") { mkdirSync(join(workspace, "nested")); writeFileSync(join(workspace, "nested", "file.txt"), "path sensitive") }
  mkdirSync(join(workspace, "node_modules")); writeFileSync(join(workspace, "node_modules", "skip"), "skip")
  mkdirSync(join(workspace, "ignored")); writeFileSync(join(workspace, "ignored", "skip"), "skip")
  writeFileSync(join(workspace, ".stop-ai-slop.yaml"), "excludePaths:\n  - ignored\n")
  if (process.platform !== "win32") symlinkSync(join(dir, "missing"), join(workspace, "ignored", "dangling-link"))
  const cmd = `"${process.execPath}" -e "console.log('ok')"`
  const verify = run(process.execPath, [nodeCli, "--verify", "--cmd", cmd])
  assert.equal(verify.status, 0, verify.stderr)
  let saved = receipt()
  assert.deepEqual(hashWorkspaceTree(workspace, ["ignored"]), { treeHash: saved.treeHash, fileCount: saved.fileCount })
  assert.equal(check().status, 0, check().stderr)
  assert.equal(check("--format", "json").status, 0)
  assert.equal(check("--max-age", "60").status, 0)
  assert.equal(run(process.execPath, [nodeCli, "--check-receipt"]).status, 0)
  if (process.platform !== "win32") {
    const link = join(workspace, "dangling-link")
    const oldReceipt = readFileSync(receiptPath)
    symlinkSync(join(dir, "missing"), link)
    let rejected = check(); assert.equal(rejected.status, 2); assert.match(rejected.stderr, /unsupported receipt workspace entry/)
    assert.equal(run(process.execPath, [nodeCli, "--check-receipt"]).status, 1)
    rejected = run(native, ["--verify", "--cmd", "exit 0"])
    assert.equal(rejected.status, 2); assert.equal(JSON.parse(readFileSync(receiptPath, "utf8")).version, 0)
    rmSync(link)
    assert.equal(check().status, 1, "preflight failure must invalidate a previously valid receipt")
    assert.equal(run(process.execPath, [nodeCli, "--check-receipt"]).status, 1)
    writeFileSync(receiptPath, oldReceipt)
    symlinkSync(dir, link, "dir")
    assert.equal(check().status, 2); rmSync(link)
    const fifoPath = join(workspace, "fifo")
    const fifo = spawnSync("mkfifo", [fifoPath], { encoding: "utf8", timeout: 30000 })
    assert.equal(fifo.status, 0)
    rejected = check(); assert.equal(rejected.status, 2); assert.match(rejected.stderr, /unsupported receipt workspace entry/)
    rmSync(fifoPath)
    assert.equal(check().status, 0)
    renameSync(join(workspace, "nested", "file.txt"), join(workspace, "nested\\file.txt"))
    assert.equal(check().status, 1, "literal backslash must not alias a directory separator")
    renameSync(join(workspace, "nested\\file.txt"), join(workspace, "nested", "file.txt"))
  }
  writeFileSync(join(workspace, "ignored", "skip"), "changed")
  assert.equal(check().status, 0)
  writeFileSync(join(workspace, "alpha.txt"), "changed\n")
  let out = check("--format", "json"); assert.equal(out.status, 1); assert.match(out.stdout, /stale receipt/)
  writeFileSync(join(workspace, "alpha.txt"), "hello\n")
  saved = receipt(); saved.cmd = "forged"; writeFileSync(receiptPath, JSON.stringify(saved))
  out = check(); assert.equal(out.status, 1); assert.match(out.stdout, /integrity digest mismatch/)
  saved = receipt(); saved.exitCode = 1; put(saved); assert.equal(check().status, 1)
  saved.exitCode = 0; saved.createdAt = "2000-02-29T12:34:56.789Z"; put(saved)
  assert.equal(check().status, 0); out = check("--max-age", "60"); assert.equal(out.status, 1); assert.match(out.stdout, /expired/)
  saved.createdAt = "2999-01-01T00:00:00.000Z"; put(saved); out = check("--max-age", "60"); assert.equal(out.status, 1); assert.match(out.stdout, /future/)
  saved.createdAt = "2023-02-29T00:00:00.000Z"; put(saved); assert.equal(check().status, 1)
  saved.createdAt = new Date().toISOString(); saved.fileCount++; put(saved); assert.equal(check().status, 1)
  saved.fileCount--; saved.outputTail = ["Unicode: 😀", "quote: \" slash: \\", "tabs\t and newline\n"]; put(saved)
  assert.equal(check().status, 0, check().stderr)
  saved.version = 2; put(saved); assert.equal(check().status, 1)
  saved.version = 1; saved.durationMs = 1.5; put(saved); assert.equal(check().status, 1)
  saved.durationMs = 0; put(saved); assert.equal(check().status, 0)
  // The unkeyed digest is forgeable. This test documents a limitation, not an authenticity guarantee.
  saved.cmd = "a command never run"; put(saved); assert.equal(check().status, 0)
  assert.equal(run(process.execPath, [nodeCli, "--check-receipt"]).status, 0, "Node v1 digest is also forgeable")
  writeFileSync(receiptPath, "{invalid"); assert.equal(check().status, 1)
  writeFileSync(receiptPath, `{"extra":"\\ud800","extra":"ok",${JSON.stringify(saved).slice(1)}`)
  assert.equal(check().status, 1, "duplicate keys cannot hide a lone surrogate")
  // Bounded and strict decoding of the input file, independently of the tree.
  put(saved)
  const encoded = readFileSync(receiptPath)
  writeFileSync(receiptPath, Buffer.concat([encoded, Buffer.alloc(1024 * 1024 - encoded.length, 0x20)]))
  assert.equal(check().status, 0, "exactly 1 MiB is allowed")
  writeFileSync(receiptPath, Buffer.concat([readFileSync(receiptPath), Buffer.from(" ")]))
  assert.equal(check().status, 2, "more than 1 MiB is refused")
  writeFileSync(receiptPath, Buffer.from([0xff]))
  assert.equal(check().status, 1, "malformed UTF-8 is rejected")
  put(saved)
  const target = join(dir, "custom.json"); put(saved); writeFileSync(target, readFileSync(receiptPath))
  assert.equal(check("--receipt", target).status, 0)
  writeFileSync(join(workspace, "big.bin"), Buffer.alloc(4 * 1024 * 1024 + 1))
  out = check(); assert.equal(out.status, 2); assert.match(out.stderr, /exceeds 4 MiB/)
  rmSync(join(workspace, "big.bin"))
  writeFileSync(join(workspace, ".stop-ai-slop.yaml"), "unsupportedOption: true\n")
  assert.equal(check().status, 2)
  writeFileSync(join(workspace, ".stop-ai-slop.yaml"), "excludePaths:\n  - ignored\n")
  const failed = run(process.execPath, [nodeCli, "--verify", "--cmd", `"${process.execPath}" -e "process.exit(3)"`])
  assert.equal(failed.status, 1, failed.stderr); assert.equal(check().status, 1)
  for (const args of [["--check-receipt", "--fix"], ["--fix", "--check-receipt"], ["--check-receipt", "--staged"], ["--check-receipt", "--harness"], ["--receipt", target], ["--check-receipt", "--max-age", "0"]]) assert.equal(run(native, args).status, 2, args.join(" "))
  if (process.platform !== "win32") {
    rmSync(receiptPath); symlinkSync(target, receiptPath)
    assert.equal(check().status, 2)
    rmSync(receiptPath)
    const fifo = spawnSync("mkfifo", [receiptPath], { encoding: "utf8", timeout: 30000 })
    if (fifo.status === 0) assert.equal(check().status, 2, "static FIFO is rejected without blocking")
  }
  console.log("native receipt: Node-generated receipt, tree changes, checksum, age, exclusions, large files and errors passed")
} finally { rmSync(dir, { recursive: true, force: true }) }
