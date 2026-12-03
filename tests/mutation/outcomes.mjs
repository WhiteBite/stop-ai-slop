#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { runMutationTest } from "../../skill/scripts/src/layers/verify/mutate.mjs"

const root = mkdtempSync(join(tmpdir(), "slop-mutation-outcomes-"))
const cli = fileURLToPath(new URL("../../skill/scripts/scan.mjs", import.meta.url))
const source = "const answer = true === true;\n"
const file = join(root, "app.js")
try {
  writeFileSync(file, source)
  // Use exec so the shell does not translate child signals into ordinary exit codes.
  if (process.platform !== "win32") {
    const test = join(root, "check.mjs")
    const node = JSON.stringify(process.execPath)
    const cmd = `exec ${node} check.mjs`
    writeFileSync(test, `import {readFileSync} from 'node:fs'; if (readFileSync('app.js','utf8').includes('!==')) setTimeout(() => {}, 5000);\n`)
    await assert.rejects(() => runMutationTest([file], root, { testCmd: cmd, timeoutMs: 300 }), /app\.js:1 strict-eq:.*timed out/)
    await assert.rejects(() => runMutationTest([file], root, { testCmd: `exec ${node} -e "setTimeout(() => {}, 5000)"`, timeoutMs: 300 }), /timed out/)
    writeFileSync(test, `import {readFileSync} from 'node:fs'; if (readFileSync('app.js','utf8').includes('!==')) process.stdout.write('x'.repeat(5 * 1024 * 1024));\n`)
    await assert.rejects(() => runMutationTest([file], root, { testCmd: cmd }), /app\.js:1 strict-eq:.*output limit exceeded/)
    await assert.rejects(() => runMutationTest([file], root, { testCmd: "kill -9 $$" }), /terminated without an exit status/)
    writeFileSync(test, `import {readFileSync} from 'node:fs'; if (readFileSync('app.js','utf8').includes('!==')) process.kill(process.pid, 'SIGKILL');\n`)
    await assert.rejects(() => runMutationTest([file], root, { testCmd: cmd }), /app\.js:1 strict-eq:.*terminated without an exit status/)
    writeFileSync(test, `import {readFileSync} from 'node:fs'; if (readFileSync('app.js','utf8').includes('!==')) process.exit(1);\n`)
    const result = await runMutationTest([file], root, { testCmd: cmd })
    assert.equal(result.killed, 1); assert.equal(result.survived, 0)
    const cliRun = spawnSync(process.execPath, [cli, "--mutate", "--test-cmd", "kill -9 $$", "app.js"], { cwd: root, encoding: "utf8" })
    assert.equal(cliRun.status, 2); assert.doesNotMatch(cliRun.stdout, /killed/)
  }
  assert.equal(readFileSync(file, "utf8"), source)
  writeFileSync(file, "const answer = 42;\n")
  await assert.rejects(() => runMutationTest([file], root, { testCmd: "exit 0" }), /not measured/)
  const empty = spawnSync(process.execPath, [cli, "--mutate", "--test-cmd", "exit 0", "app.js"], { cwd: root, encoding: "utf8" })
  assert.equal(empty.status, 2); assert.match(empty.stderr, /not measured/); assert.doesNotMatch(empty.stdout, /100%/)
  console.log("Node mutation: failures, timeouts, output limits, signals and empty candidate set fail closed")
} finally { rmSync(root, { recursive: true, force: true }) }
