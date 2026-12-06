#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { checkReceipt, runVerifyCommand } from "../../skill/scripts/src/layers/verify/receipt.mjs"

const root = mkdtempSync(join(tmpdir(), "slop-verify-process-"))
const cli = fileURLToPath(new URL("../../skill/scripts/scan.mjs", import.meta.url))
const quote = (path) => process.platform === "win32" ? `"${path}"` : `'${path.replaceAll("'", "'\\''")}'`
const cmd = `${quote(process.execPath)} verify.mjs`
const script = join(root, "verify.mjs")
const receipt = join(root, ".stop-ai-slop", "receipt.json")
const custom = join(root, ".stop-ai-slop", "custom.json")
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const pending = (path) => assert.equal(JSON.parse(readFileSync(path, "utf8")).version, 0)
function cliRun(...args) {
  const out = spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8", timeout: 10000, maxBuffer: 1024 * 1024 })
  assert.equal(out.error, undefined, out.error?.message)
  return out
}
try {
  writeFileSync(script, "process.stdout.write('hello 😃\\n'); process.stderr.write('warning\\n');\n")
  let result = await runVerifyCommand(cmd, root)
  assert.equal(result.exitCode, 0); assert.ok(Number.isSafeInteger(result.receipt.durationMs) && result.receipt.durationMs >= 0); assert.equal(result.stdout, "hello 😃\n"); assert.equal(result.stderr, "warning\n")
  assert.deepEqual(result.receipt.outputTail, ["hello 😃", "warning"])
  assert.equal(checkReceipt(root).ok, true)
  writeFileSync(script, "process.stdout.write('not passing\\n'); process.exit(3);\n")
  result = await runVerifyCommand(cmd, root)
  assert.equal(result.exitCode, 3); assert.match(result.stdout, /not passing/); assert.equal(checkReceipt(root).ok, false)
  let out = cliRun("--verify", "--cmd", cmd)
  assert.equal(out.status, 1); assert.match(out.stdout, /not passing/); assert.match(out.stdout, /receipt FAIL/)
  writeFileSync(script, "setTimeout(() => {}, 5000)\n")
  await assert.rejects(() => runVerifyCommand(cmd, root, { timeoutMs: 150, receiptPath: custom }), /timed out/)
  pending(receipt); pending(custom); assert.equal(checkReceipt(root).ok, false); assert.equal(checkReceipt(root, { receiptPath: custom }).ok, false)
  out = cliRun("--verify", "--cmd", cmd, "--verify-timeout-ms=150")
  assert.equal(out.status, 2); assert.match(out.stderr, /timed out/); assert.doesNotMatch(out.stdout, /receipt PASS|receipt FAIL/); pending(receipt)
  writeFileSync(script, "process.stdout.write('x'.repeat(8 * 1024 * 1024));\n")
  result = await runVerifyCommand(cmd, root, { timeoutMs: 5000 })
  assert.equal(result.stdout.length, 8 * 1024 * 1024); assert.equal(result.receipt.outputTail[0].length <= 120, true)
  assert.equal(checkReceipt(root).ok, true)
  for (const stream of ["stdout", "stderr"]) {
    writeFileSync(script, `process.${stream}.write('x'.repeat(9 * 1024 * 1024));\n`)
    await assert.rejects(() => runVerifyCommand(cmd, root, { timeoutMs: 5000 }), /output limit exceeded/)
    pending(receipt)
  }
  writeFileSync(script, "process.stdin.resume(); process.stdin.on('end', () => process.exit(0));\n")
  result = await runVerifyCommand(cmd, root, { timeoutMs: 3000 }); assert.equal(result.exitCode, 0); assert.equal(checkReceipt(root).ok, true)
  const goodReceipt = readFileSync(receipt)
  await assert.rejects(() => runVerifyCommand(cmd, root, { receiptPath: join(root, "outside.json") }), /direct file inside/)
  assert.deepEqual(readFileSync(receipt), goodReceipt)
  assert.equal(existsSync(join(root, "outside.json")), false)
  for (const args of [["--verify", "--cmd", cmd, "--verify-timeout-ms", "0"], ["--verify", "--cmd", cmd, "--verify-timeout-ms", "1200001"], ["--verify", "--cmd", cmd, "--format", "json"], ["--verify", "--cmd", cmd, "--check-receipt"], ["--verify", "--cmd", cmd, "--fix"], ["--verify-timeout-ms", "100"], ["--cmd", cmd], ["--verify", "--cmd", cmd, "--cmd", cmd]]) {
    out = cliRun(...args); assert.equal(out.status, 2, args.join(" "))
    assert.deepEqual(readFileSync(receipt), goodReceipt, "invalid invocation must not replace receipt")
  }
  writeFileSync(script, "import {writeFileSync} from 'node:fs'; writeFileSync('.stop-ai-slop/receipt.json', 'changed');\n")
  await assert.rejects(() => runVerifyCommand(cmd, root), /pending receipt changed/)
  assert.equal(readFileSync(receipt, "utf8"), "changed", "command-written data is not blindly overwritten")
  writeFileSync(script, "import {writeFileSync} from 'node:fs'; writeFileSync('.stop-ai-slop/custom.json', 'changed');\n")
  await assert.rejects(() => runVerifyCommand(cmd, root, { receiptPath: custom }), /pending receipt changed/)
  pending(receipt); assert.equal(readFileSync(custom, "utf8"), "changed")
  if (process.platform === "win32") {
    const ready = join(root, "windows-child-ready"), marker = join(root, "windows-child-late")
    const grandchild = `require('fs').writeFileSync(${JSON.stringify(ready)}, 'ready'); setTimeout(() => require('fs').writeFileSync(${JSON.stringify(marker)}, 'late'), 3500)`
    writeFileSync(script, `import {spawn} from 'node:child_process'; spawn(process.execPath, ['-e', ${JSON.stringify(grandchild)}], {stdio:'inherit'}); setInterval(() => {}, 1000);\n`)
    const running = assert.rejects(runVerifyCommand(cmd, root, { timeoutMs: 1500 }), (error) => { assert.match(error.message, /timed out/); assert.doesNotMatch(error.message, /cleanup failed|cleanup timed out/); return true })
    for (let i = 0; i < 100 && !existsSync(ready); i++) await delay(10)
    assert.equal(existsSync(ready), true, "grandchild started before deadline")
    await running
    pending(receipt); await delay(2300)
    assert.equal(existsSync(marker), false, "timed-out Windows descendants must not outlive cleanup")
  }
  if (process.platform !== "win32") {
    const backgroundMarker = join(root, "background-after-success")
    const background = `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(backgroundMarker)}, 'late'), 1100)`
    writeFileSync(script, `import {spawn} from 'node:child_process'; spawn(process.execPath, ['-e', ${JSON.stringify(background)}], {stdio:'ignore'}).unref(); process.exit(0);\n`)
    result = await runVerifyCommand(cmd, root); assert.equal(result.exitCode, 0); assert.equal(checkReceipt(root).ok, true)
    await delay(1300); assert.equal(existsSync(backgroundMarker), false); assert.equal(checkReceipt(root).ok, true)
    await assert.rejects(() => runVerifyCommand("kill -9 $$", root), /terminated without an exit status/)
    pending(receipt)
    const marker = join(root, "late")
    const child = `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(marker)}, 'late'), 1200)`
    writeFileSync(script, `import {spawn} from 'node:child_process'; spawn(process.execPath, ['-e', ${JSON.stringify(child)}], {stdio:'inherit'}); setInterval(() => {}, 1000);\n`)
    await assert.rejects(() => runVerifyCommand(cmd, root, { timeoutMs: 250 }), /timed out/)
    pending(receipt); await delay(1400); assert.equal(existsSync(marker), false)
    const orphanMarker = join(root, "orphan-late")
    const orphan = `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(orphanMarker)}, 'late'), 1200)`
    const shellExit = `${quote(process.execPath)} -e ${quote(orphan)} & exit 0`
    await assert.rejects(() => runVerifyCommand(shellExit, root, { timeoutMs: 250 }), /timed out/)
    pending(receipt); await delay(1400); assert.equal(existsSync(orphanMarker), false, "timed-out descendants with inherited pipes must be signalled after shell exit")
    const ready = join(root, "ready")
    writeFileSync(script, `import {writeFileSync} from 'node:fs'; writeFileSync(${JSON.stringify(ready)}, 'ready'); setInterval(() => {}, 1000);\n`)
    const processRun = spawn(process.execPath, [cli, "--verify", "--cmd", cmd], { cwd: root, stdio: ["ignore", "pipe", "pipe"] })
    let stderr = ""
    processRun.stderr.on("data", (chunk) => { stderr += chunk })
    processRun.stdout.resume()
    const finished = new Promise((resolve) => processRun.once("close", (code, signal) => resolve({ code, signal })))
    try {
      for (let i = 0; i < 50 && !existsSync(ready); i++) await delay(50)
      assert.equal(readFileSync(ready, "utf8"), "ready")
      processRun.kill("SIGTERM")
      const status = await finished
      assert.equal(status.code, 2); assert.equal(status.signal, null); assert.match(stderr, /SIGTERM/); pending(receipt)
    } finally {
      if (processRun.exitCode === null && processRun.signalCode === null) { processRun.kill("SIGTERM"); await finished }
    }
  }
  console.log("Node verify: bounded output, deadline, pending receipt, exit codes and process interruption passed")
} finally { rmSync(root, { recursive: true, force: true }) }
