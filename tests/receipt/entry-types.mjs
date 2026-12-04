#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { checkReceipt, hashWorkspaceTree, runVerifyCommand } from "../../skill/scripts/src/layers/verify/receipt.mjs"

const parent = mkdtempSync(join(tmpdir(), "slop-receipt-types-"))
const root = join(parent, "workspace")
const target = join(parent, "target")
const marker = join(parent, "ran")
const receipt = join(root, ".stop-ai-slop", "receipt.json")
const cli = fileURLToPath(new URL("../../skill/scripts/scan.mjs", import.meta.url))
const quote = (path) => process.platform === "win32" ? `"${path}"` : `'${path.replaceAll("'", "'\\''")}'`
const cmd = `${quote(process.execPath)} -e ${quote("require('fs').writeFileSync(process.env.SLOP_ENTRY_MARKER,'ran')")}`
const previous = process.env.SLOP_ENTRY_MARKER
process.env.SLOP_ENTRY_MARKER = marker
mkdirSync(root); writeFileSync(target, "first")
try {
  writeFileSync(join(root, "source.txt"), "source")
  await runVerifyCommand(cmd, root)
  assert.equal(checkReceipt(root).ok, true)
  rmSync(marker)
  if (process.platform !== "win32") {
    const link = join(root, "link")
    symlinkSync(target, link)
    assert.throws(() => hashWorkspaceTree(root), /unsupported receipt workspace entry: link/)
    assert.equal(checkReceipt(root).ok, false, "new link must not be invisible to receipt checking")
    await assert.rejects(() => runVerifyCommand(cmd, root), /unsupported receipt workspace entry/)
    assert.equal(existsSync(marker), false)
    assert.equal(JSON.parse(readFileSync(receipt, "utf8")).version, 0)
    const cliRun = spawnSync(process.execPath, [cli, "--verify", "--cmd", cmd], { cwd: root, encoding: "utf8", timeout: 10000 })
    assert.equal(cliRun.status, 2); assert.match(cliRun.stderr, /unsupported receipt workspace entry/)
    assert.doesNotThrow(() => hashWorkspaceTree(root, ["link"]))
    await runVerifyCommand(cmd, root, { excludePaths: ["link"] })
    writeFileSync(target, "changed")
    assert.equal(checkReceipt(root, { excludePaths: ["link"] }).ok, true, "excluded link is outside evidence")
    rmSync(link); rmSync(marker)
    const dir = join(root, "dir")
    symlinkSync(parent, dir, "dir")
    assert.throws(() => hashWorkspaceTree(root), /unsupported receipt workspace entry: dir/)
    rmSync(dir)
    const fifo = join(root, "pipe")
    const mkfifo = spawnSync("mkfifo", [fifo], { timeout: 10000 })
    assert.equal(mkfifo.status, 0)
    assert.throws(() => hashWorkspaceTree(root), /unsupported receipt workspace entry: pipe/)
    assert.doesNotThrow(() => hashWorkspaceTree(root, ["pipe"]))
    rmSync(fifo)
    const code = "require('fs').symlinkSync(process.env.SLOP_ENTRY_MARKER,'new-link')"
    await assert.rejects(() => runVerifyCommand(`${quote(process.execPath)} -e ${quote(code)}`, root), /unsupported receipt workspace entry/)
    assert.equal(JSON.parse(readFileSync(receipt, "utf8")).version, 0)
    rmSync(join(root, "new-link"))
    const skipped = join(root, "node_modules")
    mkdirSync(skipped); symlinkSync(target, join(skipped, "ignored"))
    assert.doesNotThrow(() => hashWorkspaceTree(root))
  } else console.log("SKIP: symlink and FIFO cases require POSIX")
  console.log("Node receipt: included non-regular entries fail closed; exclusions remain outside evidence")
} finally {
  if (previous === undefined) delete process.env.SLOP_ENTRY_MARKER
  else process.env.SLOP_ENTRY_MARKER = previous
  rmSync(parent, { recursive: true, force: true })
}
