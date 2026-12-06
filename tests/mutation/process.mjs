#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { runCommand } from "../../skill/scripts/src/layers/verify/command-process.mjs"
const runMutationCommand = async (command, cwd, timeoutMs) => (await runCommand(command, cwd, { timeoutMs, maxOutputBytes: 4 * 1024 * 1024, captureOutput: false, label: "--mutate test" })).exitCode

const root = mkdtempSync(join(tmpdir(), "slop-mutation-process-"))
const cli = fileURLToPath(new URL("../../skill/scripts/scan.mjs", import.meta.url))
const quote = (path) => process.platform === "win32" ? `"${path}"` : `'${path.replaceAll("'", "'\\''")}'`
const node = quote(process.execPath)
const cmd = `${node} worker.mjs`
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
try {
  writeFileSync(join(root, "worker.mjs"), "process.exit(0)\n")
  assert.equal(await runMutationCommand(cmd, root, 2000), 0)
  writeFileSync(join(root, "worker.mjs"), "process.exit(7)\n")
  assert.equal(await runMutationCommand(cmd, root, 2000), 7)
  writeFileSync(join(root, "worker.mjs"), "process.stdin.resume(); process.stdin.on('end', () => process.exit(0));\n")
  assert.equal(await runMutationCommand(cmd, root, 2000), 0)
  await assert.rejects(() => runMutationCommand(cmd, join(root, "missing"), 2000), /could not run/)
  writeFileSync(join(root, "worker.mjs"), "process.stderr.write('x'.repeat(5 * 1024 * 1024));\n")
  await assert.rejects(() => runMutationCommand(cmd, root, 2000), /output limit exceeded/)
  if (process.platform !== "win32") {
    const marker = join(root, "late-write")
    for (const exitCode of [0, 7]) {
      const delayed = `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(marker)}, 'bad'), 1100)`
      writeFileSync(join(root, "worker.mjs"), `import {spawn} from 'node:child_process'; spawn(process.execPath, ['-e', ${JSON.stringify(delayed)}], {stdio:'ignore'}).unref(); process.exit(${exitCode});\n`)
      assert.equal(await runMutationCommand(cmd, root, 2000), exitCode)
      await delay(1300)
      assert.equal(existsSync(marker), false, `normal exit ${exitCode} must terminate same-group descendants that closed pipes`)
    }
    const child = `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(marker)}, 'bad'), 1100)`
    writeFileSync(join(root, "worker.mjs"), `import {spawn} from 'node:child_process'; spawn(process.execPath, ['-e', ${JSON.stringify(child)}], {stdio:'inherit'}); setInterval(() => {}, 1000);\n`)
    const start = Date.now()
    await assert.rejects(() => runMutationCommand(cmd, root, 250), /timed out/)
    assert.ok(Date.now() - start < 3000, "timeout must not wait for inherited pipes")
    await delay(1300)
    assert.equal(existsSync(marker), false, "the live shell's process group must be signaled")
    writeFileSync(join(root, "worker.mjs"), `import {spawn} from 'node:child_process'; spawn(process.execPath, ['-e', ${JSON.stringify(child)}], {stdio:'inherit'}); process.stdout.write('x'.repeat(5 * 1024 * 1024)); setInterval(() => {}, 1000);\n`)
    await assert.rejects(() => runMutationCommand(cmd, root, 2000), /output limit exceeded/)
    await delay(1300)
    assert.equal(existsSync(marker), false, "output overflow must signal the live process group")
    writeFileSync(join(root, "worker.mjs"), `import {spawn} from 'node:child_process'; spawn(process.execPath, ['-e', 'setTimeout(() => {}, 1200)'], {stdio:'inherit'}).unref(); process.exit(0);\n`)
    const exitedStart = Date.now()
    await assert.rejects(() => runMutationCommand(cmd, root, 250), /timed out/)
    assert.ok(Date.now() - exitedStart < 3000, "exited shell with inherited pipes must not hang")
    await delay(1300)
    writeFileSync(join(root, "app.js"), "const x = 1 === 1;\n")
    writeFileSync(join(root, "worker.mjs"), "setInterval(() => {}, 1000);\n")
    let cliRun = spawnSync(process.execPath, [cli, "--mutate", "--test-cmd", cmd, "--mutation-timeout-ms=200", "app.js"], { cwd: root, encoding: "utf8", timeout: 5000 })
    assert.equal(cliRun.status, 2); assert.match(cliRun.stderr, /baseline.*timed out/); assert.doesNotMatch(cliRun.stdout, /killed/)
    for (const value of ["0", "1200001", "1.5"]) {
      cliRun = spawnSync(process.execPath, [cli, "--mutate", "--test-cmd", cmd, "--mutation-timeout-ms", value, "app.js"], { cwd: root, encoding: "utf8", timeout: 5000 })
      assert.equal(cliRun.status, 2); assert.match(cliRun.stderr, /mutation-timeout-ms/)
    }
    const wrongMode = spawnSync(process.execPath, [cli, "--verify", "--cmd", "exit 0", "--mutation-timeout-ms", "100"], { cwd: root, encoding: "utf8", timeout: 5000 })
    assert.equal(wrongMode.status, 2); assert.match(wrongMode.stderr, /requires --mutate/)
    const ready = join(root, "ready")
    const late = join(root, "interrupt-late")
    const lateChild = `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(late)}, 'bad'), 1500)`
    writeFileSync(join(root, "worker.mjs"), `import {spawn} from 'node:child_process'; import {writeFileSync} from 'node:fs'; spawn(process.execPath, ['-e', ${JSON.stringify(lateChild)}], {stdio:'inherit'}); writeFileSync(${JSON.stringify(ready)}, 'ready'); setInterval(() => {}, 1000);\n`)
    for (const signal of ["SIGTERM", "SIGINT"]) {
      rmSync(ready, { force: true })
      const interrupted = spawn(process.execPath, [cli, "--mutate", "--test-cmd", cmd, "app.js"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] })
      let stderr = ""
      interrupted.stderr.on("data", (data) => { stderr += data })
      interrupted.stdout.resume()
      const completion = new Promise((resolve) => interrupted.once("close", (code, exitSignal) => resolve({ code, signal: exitSignal })))
      try {
        for (let i = 0; i < 50 && !existsSync(ready); i++) await delay(50)
        assert.equal(readFileSync(ready, "utf8"), "ready")
        interrupted.kill(signal)
        const status = await completion
        assert.equal(status.code, 2); assert.equal(status.signal, null); assert.match(stderr, new RegExp(signal))
        await delay(1700)
        assert.equal(existsSync(late), false, "interruption must signal the live process group")
      } finally {
        if (interrupted.exitCode === null && interrupted.signalCode === null) {
          interrupted.kill("SIGTERM")
          await completion
        }
      }
    }
  }
  console.log("Node mutation process: bounded streams, deadlines, exit status and POSIX group cleanup passed")
} finally { rmSync(root, { recursive: true, force: true }) }
