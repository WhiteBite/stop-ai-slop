#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, linkSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { runMutationTest } from "../../skill/scripts/src/layers/verify/mutate.mjs"
import { createMutationWorkspace } from "../../skill/scripts/src/layers/verify/mutation-workspace.mjs"

const parent = mkdtempSync(join(tmpdir(), "slop-mutation-isolation-"))
const root = join(parent, "project")
const cli = fileURLToPath(new URL("../../skill/scripts/scan.mjs", import.meta.url))
const app = join(root, "app.js")
const original = "const x = 1 === 1 && true;\r\nconst y = 2;\r\n"
const nodeCommand = process.platform === "win32" ? `"${process.execPath}"` : `'${process.execPath.replaceAll("'", "'\\''")}'`
const cmd = `${nodeCommand} check.mjs`
mkdirSync(root)
const previousTmp = process.env.TMPDIR
if (process.platform !== "win32") process.env.TMPDIR = parent
try {
  writeFileSync(app, original)
  mkdirSync(join(root, "node_modules"))
  writeFileSync(join(root, "node_modules", "protected"), "untouched")
  writeFileSync(join(root, "check.mjs"), `import {existsSync,readFileSync,writeFileSync} from 'node:fs';\nif (existsSync('marker') || existsSync('node_modules')) process.exit(5);\nif (!readFileSync('app.js','utf8').endsWith('\\r\\n')) process.exit(6);\nwriteFileSync('marker', 'created');\n`)
  const result = await runMutationTest(["app.js"], root, { testCmd: cmd })
  assert.equal(result.total, 2); assert.equal(result.survived, 2); assert.equal(result.killed, 0)
  assert.equal(readFileSync(app, "utf8"), original)
  assert.equal(readFileSync(join(root, "node_modules", "protected"), "utf8"), "untouched")
  assert.equal(existsSync(join(root, "marker")), false)
  const cliRun = spawnSync(process.execPath, [cli, "--mutate", "--test-cmd", cmd, "app.js"], { cwd: root, encoding: "utf8" })
  assert.equal(cliRun.status, 0, cliRun.stderr); assert.match(cliRun.stdout, /killed 0\/2/)
  const emptyScope = await runMutationTest(["app.js"], root, { testCmd: cmd, selection: new Map() })
  assert.equal(emptyScope.noop, true); assert.equal(emptyScope.total, 0)
  await assert.rejects(() => runMutationTest(["app.js"], root, { testCmd: cmd, maxMutants: 1001 }), /between 1 and 1000/)
  writeFileSync(app, "const x = 1 === 1;\r\nconst y = 2;\n")
  await assert.rejects(() => runMutationTest(["app.js"], root, { testCmd: cmd }), /mixed line endings/)
  writeFileSync(app, Buffer.from([0xff, 0x3d, 0x3d, 0x3d]))
  await assert.rejects(() => runMutationTest(["app.js"], root, { testCmd: cmd }), /non-UTF-8/)
  writeFileSync(app, original)
  writeFileSync(join(root, "large.dat"), Buffer.alloc(4 * 1024 * 1024 + 1))
  await assert.rejects(() => runMutationTest(["app.js"], root, { testCmd: cmd }), /exceeds 4 MiB/)
  rmSync(join(root, "large.dat"))
  if (process.platform !== "win32") {
    const hardlink = join(parent, "hardlink.js")
    linkSync(app, hardlink)
    const run = await runMutationTest(["app.js"], root, { testCmd: cmd })
    assert.equal(run.survived, 2); assert.equal(readFileSync(hardlink, "utf8"), original)
    symlinkSync(hardlink, join(root, "other-link"))
    await assert.rejects(() => runMutationTest(["app.js"], root, { testCmd: cmd }), /symlink in mutation workspace/)
    rmSync(join(root, "other-link"))
    const fifo = spawnSync("mkfifo", [join(root, "pipe")], { encoding: "utf8" })
    assert.equal(fifo.status, 0, fifo.stderr)
    await assert.rejects(() => runMutationTest(["app.js"], root, { testCmd: cmd }), /non-regular entry/)
    rmSync(join(root, "pipe"))
    assert.ok(!readdirSync(parent).some((name) => name.startsWith("slop-mutation-")), "temporary trees must be removed after success and copy failure")
    process.env.TMPDIR = root
    assert.throws(() => createMutationWorkspace(root), /temporary directory must be outside/)
  }
  console.log("Node mutation isolation: fresh copies, bounds, encodings and cleanup passed")
} finally {
  if (previousTmp === undefined) delete process.env.TMPDIR
  else process.env.TMPDIR = previousTmp
  rmSync(parent, { recursive: true, force: true })
}
