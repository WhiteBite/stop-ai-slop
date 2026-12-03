#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { checkReceipt, hashWorkspaceTree, runVerifyCommand } from "../../skill/scripts/src/layers/verify/receipt.mjs"

const parent = mkdtempSync(join(tmpdir(), "slop-receipt-encoding-"))
const root = join(parent, "workspace")
const marker = join(parent, "command-ran")
const receipt = join(root, ".stop-ai-slop", "receipt.json")
const cli = fileURLToPath(new URL("../../skill/scripts/scan.mjs", import.meta.url))
const quote = (path) => process.platform === "win32" ? `"${path}"` : `'${path.replaceAll("'", "'\\''")}'`
const command = `${quote(process.execPath)} -e ${quote("require('fs').writeFileSync(process.env.SLOP_ENCODING_MARKER,'ran')")}`
const previous = process.env.SLOP_ENCODING_MARKER
process.env.SLOP_ENCODING_MARKER = marker
mkdirSync(root)
try {
  const bomName = "\ufeffhello.txt"
  writeFileSync(join(root, bomName), "hello")
  const digest = (s) => createHash("sha256").update(s).digest("hex")
  assert.deepEqual(hashWorkspaceTree(root), { treeHash: digest(`${bomName}\0${digest("hello")}\n`), fileCount: 1 }, "valid names including a leading BOM must retain their exact bytes")
  if (process.platform !== "win32") {
    const replacement = join(root, "\ufffd.txt")
    const invalid = Buffer.concat([Buffer.from(root + "/"), Buffer.from([0xff]), Buffer.from(".txt")])
    writeFileSync(replacement, "safe")
    await runVerifyCommand(command, root)
    assert.equal(checkReceipt(root).ok, true)
    rmSync(marker)
    writeFileSync(invalid, "different")
    const oldNames = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name).sort()
    const oldHash = () => digest(oldNames.map((name) => `${name}\0${digest(readFileSync(join(root, name)))}\n`).join(""))
    const oldBefore = oldHash()
    writeFileSync(invalid, "changed without changing the aliased file")
    assert.equal(oldHash(), oldBefore, "the old lossy traversal read the replacement-character file twice")
    assert.throws(() => hashWorkspaceTree(root), /non-UTF-8 path/)
    assert.equal(checkReceipt(root).ok, false, "an invalid name must not alias a valid replacement-character name")
    await assert.rejects(() => runVerifyCommand(command, root), /non-UTF-8 path/)
    assert.equal(existsSync(marker), false)
    assert.equal(JSON.parse(readFileSync(receipt, "utf8")).version, 0)
    const out = spawnSync(process.execPath, [cli, "--verify", "--cmd", command], { cwd: root, encoding: "utf8", timeout: 30000 })
    assert.equal(out.status, 2); assert.match(out.stderr, /non-UTF-8 path/); assert.equal(existsSync(marker), false)
    rmSync(invalid)
    const dir = join(root, "excluded")
    mkdirSync(dir)
    const nestedInvalid = Buffer.concat([Buffer.from(dir + "/"), Buffer.from([0xff])])
    writeFileSync(nestedInvalid, "excluded")
    assert.throws(() => hashWorkspaceTree(root), /non-UTF-8 path/)
    assert.doesNotThrow(() => hashWorkspaceTree(root, ["excluded"]))
    rmSync(nestedInvalid)
    const postCommand = `${quote(process.execPath)} -e ${quote("require('fs').writeFileSync(Buffer.from([255]),'new')")}`
    await assert.rejects(() => runVerifyCommand(postCommand, root), /non-UTF-8 path/)
    assert.equal(JSON.parse(readFileSync(receipt, "utf8")).version, 0)
    rmSync(Buffer.concat([Buffer.from(root + "/"), Buffer.from([255])]))
  } else console.log("SKIP: POSIX invalid-byte filenames cannot be created on Windows")
  console.log("Node receipt: exact UTF-8 path encoding and invalid-name fail-closed checks passed")
} finally {
  if (previous === undefined) delete process.env.SLOP_ENCODING_MARKER
  else process.env.SLOP_ENCODING_MARKER = previous
  rmSync(parent, { recursive: true, force: true })
}
