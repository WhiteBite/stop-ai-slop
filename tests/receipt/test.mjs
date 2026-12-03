#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { accessSync, chmodSync, constants, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { checkReceipt, computeReceiptDigest, hashWorkspaceTree, runVerifyCommand } from "../../skill/scripts/src/layers/verify/receipt.mjs"
import { evaluateStopCheck } from "../../skill/scripts/src/layers/epistemic/checks.mjs"

const cli = fileURLToPath(new URL("../../skill/scripts/scan.mjs", import.meta.url))
const dir = mkdtempSync(join(tmpdir(), "slop-receipt-test-"))
const claim = JSON.stringify({ last_assistant_message: "All tests pass." })
try {
  writeFileSync(join(dir, "app.js"), "const value = 1\n")
  const { receiptPath, exitCode } = await runVerifyCommand(`"${process.execPath}" -e "process.exit(0)"`, dir)
  assert.equal(exitCode, 0)
  const valid = JSON.parse(readFileSync(receiptPath, "utf8"))
  const write = (value, resign = false) => {
    if (resign) value.receiptHash = computeReceiptDigest(value)
    writeFileSync(receiptPath, JSON.stringify(value))
  }
  assert.equal(checkReceipt(dir, { maxAgeSec: 60 }).ok, true)
  assert.equal(evaluateStopCheck(claim, dir).findings.length, 0)
  for (const value of [null, [], "receipt", 42, {}, { ...valid, cmd: null }, { ...valid, outputTail: [1] }, { ...valid, durationMs: -1 }, { ...valid, exitCode: 0.5 }, { ...valid, treeHash: "z".repeat(64) }, { ...valid, createdAt: "2023-02-29T00:00:00.000Z" }, { ...valid, createdAt: "not a date" }]) {
    write(value)
    const result = checkReceipt(dir, { maxAgeSec: 60 })
    assert.equal(result.ok, false, JSON.stringify(value))
    assert.match(result.findings[0].reason, /invalid receipt structure/)
    assert.ok(evaluateStopCheck(claim, dir).findings.some((f) => f.rule === "epistemic/unverified-claim"))
  }
  for (const value of [{ ...valid, createdAt: "2023-02-29T00:00:00.000Z" }, { ...valid, cmd: null }, { ...valid, durationMs: -1 }]) {
    write(value, true)
    assert.equal(checkReceipt(dir).ok, false, "invalid shape must be rejected even when digest is recomputed")
  }
  write({ ...valid, createdAt: "2999-01-01T00:00:00.000Z" }, true)
  assert.match(checkReceipt(dir, { maxAgeSec: 60 }).findings[0].reason, /future/)
  assert.ok(evaluateStopCheck(claim, dir, { maxAgeSec: 60 }).findings.some((f) => f.rule === "epistemic/unverified-claim"))
  write({ ...valid, createdAt: "2000-01-01T00:00:00.000Z" }, true)
  assert.match(checkReceipt(dir, { maxAgeSec: 60 }).findings[0].reason, /expired/)
  write({ ...valid, fileCount: valid.fileCount + 1 }, true)
  assert.match(checkReceipt(dir).findings[0].reason, /stale/)
  write({ ...valid, cmd: "changed without recomputing digest" })
  assert.match(checkReceipt(dir).findings[0].reason, /digest mismatch/)
  write(null)
  const cliCheck = spawnSync(process.execPath, [cli, "--check-receipt"], { cwd: dir, encoding: "utf8", timeout: 30000 })
  assert.equal(cliCheck.status, 1, cliCheck.stderr)
  assert.doesNotMatch(cliCheck.stderr, /TypeError|stack trace/)
  for (const section of ["harnessRules"]) {
    for (const severity of ["off", "warning"]) {
      const config = join(dir, ".stop-ai-slop.yaml")
      writeFileSync(config, `${section}:\n  verify/receipt-invalid: ${severity}\n`)
      const configured = spawnSync(process.execPath, [cli, "--check-receipt"], { cwd: dir, encoding: "utf8", timeout: 30000 })
      assert.equal(configured.status, 1, `${section}=${severity}: ${configured.stdout} ${configured.stderr}`)
      assert.match(configured.stdout, /verify\/receipt-invalid/)
      rmSync(config)
    }
  }
  const stop = spawnSync(process.execPath, [cli, "--stop-check"], { cwd: dir, input: claim, encoding: "utf8", timeout: 30000 })
  assert.equal(stop.status, 1, stop.stderr)
  assert.match(stop.stdout, /epistemic\/unverified-claim/)
  write({ ...valid, cmd: "never executed" }, true)
  assert.equal(checkReceipt(dir).ok, true, "unkeyed digest still cannot authenticate a receipt")
  const versionModule = fileURLToPath(new URL("../../skill/scripts/src/layers/verify/receipt.mjs", import.meta.url))
  const simulateVersionChange = `
    const fs = require('node:fs');
    const { syncBuiltinESMExports } = require('node:module');
    const originalFstat = fs.fstatSync, originalLstat = fs.lstatSync;
    let fdChecks = 0, pathChecks = 0;
    const altered = stat => { const fake = Object.create(stat); Object.defineProperty(fake, 'mtimeNs', {value: stat.mtimeNs + 1n}); return fake; };
    fs.fstatSync = function(fd, options) {
      const stat = originalFstat.call(this, fd, options);
      if (!options?.bigint) return stat;
      fdChecks++;
      return (process.argv[3] === 'open' && fdChecks === 1) || (process.argv[3] === 'read' && fdChecks === 2) ? altered(stat) : stat;
    };
    fs.lstatSync = function(path, options) {
      const stat = originalLstat.call(this, path, options);
      if (path === process.argv[2] && options?.bigint && ++pathChecks === 2 && process.argv[3] === 'path') return altered(stat);
      return stat;
    };
    syncBuiltinESMExports();
    import(require('node:url').pathToFileURL(process.argv[4]).href).then(({checkReceipt}) => {
      if (checkReceipt(process.argv[1], {receiptPath: process.argv[2]}).ok) process.exit(1);
    });`
  for (const mode of ["open", "read", "path"]) {
    const changed = spawnSync(process.execPath, ["-e", simulateVersionChange, dir, receiptPath, mode, versionModule], { encoding: "utf8", timeout: 30000 })
    assert.equal(changed.error, undefined, changed.error?.message)
    assert.equal(changed.status, 0, `${mode}: ${changed.stderr}`)
  }
  const surrogate = { ...valid, cmd: String.fromCharCode(0xd800) }
  write(surrogate, true)
  assert.equal(checkReceipt(dir).ok, false, "lone surrogate is invalid")
  writeFileSync(receiptPath, `{"extra":"\\ud800","extra":"ok",${JSON.stringify(valid).slice(1)}`)
  assert.equal(checkReceipt(dir).ok, false, "duplicate keys cannot hide a lone surrogate")
  const boundedPath = join(dir, ".stop-ai-slop", "bounded.json")
  const compact = JSON.stringify(valid)
  const padded = compact + " ".repeat(1024 * 1024 - Buffer.byteLength(compact))
  writeFileSync(boundedPath, padded)
  assert.equal(checkReceipt(dir, { receiptPath: boundedPath }).ok, true, "1 MiB receipt is accepted")
  writeFileSync(boundedPath, padded + " ")
  assert.equal(checkReceipt(dir, { receiptPath: boundedPath }).ok, false, "receipt over 1 MiB is rejected")
  writeFileSync(boundedPath, Buffer.concat([Buffer.from('{"cmd":"'), Buffer.from([0xff]), Buffer.from('"}')]))
  assert.equal(checkReceipt(dir, { receiptPath: boundedPath }).ok, false)
  assert.equal(checkReceipt(dir, { receiptPath: join(dir, ".stop-ai-slop") }).ok, false)
  rmSync(boundedPath)
  write({ ...valid, cmd: "never executed" }, true)
  const missingRoot = join(dir, "missing-directory")
  assert.throws(() => hashWorkspaceTree(missingRoot), /cannot read receipt workspace directory/)
  assert.match(checkReceipt(missingRoot, { receiptPath }).findings[0].reason, /cannot check workspace tree/)
  assert.ok(evaluateStopCheck(claim, missingRoot, { receiptPath }).findings.some((f) => f.rule === "epistemic/unverified-claim"))

  const pendingCommand = `"${process.execPath}" -e "const fs=require('fs');if(JSON.parse(fs.readFileSync('.stop-ai-slop/receipt.json','utf8')).version!==0)process.exit(9)"`
  assert.equal((await runVerifyCommand(pendingCommand, dir)).exitCode, 0, "command must observe pending receipt")
  const custom = join(dir, ".stop-ai-slop", "custom.json")
  const customRun = await runVerifyCommand(`"${process.execPath}" -e "process.exit(0)"`, dir, { receiptPath: custom })
  assert.equal(customRun.exitCode, 0)
  assert.equal(checkReceipt(dir).ok, false, "custom verification invalidates the default receipt")
  assert.equal(checkReceipt(dir, { receiptPath: custom }).ok, true)
  if (process.platform !== "win32") {
    await runVerifyCommand(`"${process.execPath}" -e "process.exit(0)"`, dir)
    assert.equal(checkReceipt(dir).ok, true)
    const interrupted = spawnSync(process.execPath, [cli, "--verify", "--cmd", "kill -9 $PPID"], { cwd: dir, encoding: "utf8", timeout: 30000 })
    assert.equal(interrupted.signal, "SIGKILL", interrupted.stderr)
    assert.equal(checkReceipt(dir).ok, false, "interrupted verification leaves pending, not old success")
    assert.ok(evaluateStopCheck(claim, dir).findings.some((f) => f.rule === "epistemic/unverified-claim"))
    const readLink = join(dir, ".stop-ai-slop", "read-link.json")
    symlinkSync(receiptPath, readLink)
    assert.match(checkReceipt(dir, { receiptPath: readLink }).findings[0].reason, /not a regular file/, "receipt symlinks are rejected")
    rmSync(readLink)
    const fifo = join(dir, ".stop-ai-slop", "receipt.fifo")
    const made = spawnSync("mkfifo", [fifo], { encoding: "utf8", timeout: 30000 })
    if (made.status === 0) {
      const fifoCheck = spawnSync(process.execPath, [cli, "--check-receipt", "--receipt", fifo], { cwd: dir, encoding: "utf8", timeout: 30000 })
      assert.equal(fifoCheck.error, undefined, fifoCheck.error?.message)
      assert.equal(fifoCheck.status, 1, fifoCheck.stderr)
      rmSync(fifo)
    }
    const victim = join(dir, "victim.txt")
    writeFileSync(victim, "do not overwrite")
    const linked = join(dir, ".stop-ai-slop", "linked.json")
    symlinkSync(victim, linked)
    await assert.rejects(() => runVerifyCommand("exit 0", dir, { receiptPath: linked }), /regular single-link file/)
    assert.equal(readFileSync(victim, "utf8"), "do not overwrite")
    rmSync(linked); linkSync(victim, linked)
    await assert.rejects(() => runVerifyCommand("exit 0", dir, { receiptPath: linked }), /regular single-link file/)
    assert.equal(readFileSync(victim, "utf8"), "do not overwrite")
    const receiptModule = fileURLToPath(new URL("../../skill/scripts/src/layers/verify/receipt.mjs", import.meta.url))
    const stalePreflight = `
      const fs = require('node:fs');
      const { syncBuiltinESMExports } = require('node:module');
      const original = fs.lstatSync;
      fs.lstatSync = function(path, ...args) {
        const stat = original.call(this, path, ...args);
        if (path !== process.argv[2]) return stat;
        const fake = Object.create(stat);
        Object.defineProperty(fake, 'nlink', { value: 1 });
        return fake;
      };
      syncBuiltinESMExports();
      import(require('node:url').pathToFileURL(process.argv[3]).href).then(async ({runVerifyCommand}) => {
        try { await runVerifyCommand('exit 0', process.argv[1], {receiptPath: process.argv[2]}); process.exit(1); }
        catch (error) { if (!/regular single-link file/.test(error.message)) { console.error(error); process.exit(2); } }
      });`
    const spoofed = spawnSync(process.execPath, ["-e", stalePreflight, dir, linked, receiptModule], { encoding: "utf8", timeout: 30000 })
    assert.equal(spoofed.error, undefined, spoofed.error?.message)
    assert.equal(spoofed.status, 0, spoofed.stderr)
    assert.equal(readFileSync(victim, "utf8"), "do not overwrite", "opened hardlink must be rejected before truncation even if preflight is stale")
    const other = join(dir, "other-project"), outside = join(dir, "outside")
    mkdirSync(other); mkdirSync(outside); symlinkSync(outside, join(other, ".stop-ai-slop"))
    await assert.rejects(() => runVerifyCommand("exit 0", other), /must be a real directory/)
    await assert.rejects(() => runVerifyCommand("exit 0", other, { receiptPath: ".stop-ai-slop/nested/receipt.json" }), /direct file inside/)
    assert.throws(() => readFileSync(join(outside, "receipt.json")), { code: "ENOENT" })
    assert.throws(() => readFileSync(join(outside, "nested")), { code: "ENOENT" })
    rmSync(join(other, ".stop-ai-slop")); rmSync(other, { recursive: true }); rmSync(outside, { recursive: true })
    rmSync(linked)

    const locked = join(dir, "locked.txt")
    writeFileSync(locked, "private")
    await runVerifyCommand("exit 0", dir)
    chmodSync(locked, 0)
    let denied = false
    try { accessSync(locked, constants.R_OK) } catch { denied = true }
    try {
      if (denied) {
        assert.match(checkReceipt(dir).findings[0].reason, /cannot check workspace tree/)
        await assert.rejects(() => runVerifyCommand("exit 0", dir), /cannot read receipt workspace file/)
        assert.equal(checkReceipt(dir).ok, false, "failed workspace hash leaves a pending receipt")
      }
    } finally { chmodSync(locked, 0o600); rmSync(locked) }
    const lockedDir = join(dir, "locked-dir")
    mkdirSync(lockedDir); writeFileSync(join(lockedDir, "file.txt"), "private")
    await runVerifyCommand("exit 0", dir)
    chmodSync(lockedDir, 0)
    let dirDenied = false
    try { accessSync(lockedDir, constants.R_OK) } catch { dirDenied = true }
    try {
      if (dirDenied) assert.match(checkReceipt(dir).findings[0].reason, /cannot check workspace tree/)
    } finally { chmodSync(lockedDir, 0o700); rmSync(lockedDir, { recursive: true }) }
  }
  console.log("receipt: malformed shapes and timestamps fail closed, counts checked, CLI and Stop covered; forgery remains possible")
} finally { rmSync(dir, { recursive: true, force: true }) }
