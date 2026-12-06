#!/usr/bin/env node
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { hashWorkspaceTree } from "../../skill/scripts/src/layers/verify/receipt.mjs"

const root = mkdtempSync(join(tmpdir(), "slop-workspace-stability-"))
const modulePath = fileURLToPath(new URL("../../skill/scripts/src/layers/verify/receipt.mjs", import.meta.url))
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex")
try {
  const stable = join(root, "stable"); mkdirSync(stable)
  const files = ["empty.txt", "normal.txt", "boundary.bin"]
  for (const [name, bytes] of [[files[0], Buffer.alloc(0)], [files[1], Buffer.from("hello\n")], [files[2], Buffer.alloc(4 * 1024 * 1024, 0x61)]]) writeFileSync(join(stable, name), bytes)
  const expectedInput = files.sort().map((file) => `${file}\0${digest(readFileSync(join(stable, file)))}\n`).join("")
  assert.deepEqual(hashWorkspaceTree(stable), { treeHash: digest(expectedInput), fileCount: files.length }, "v1 full-content hashes remain compatible through 4 MiB")
  const large = join(stable, "large.bin")
  writeFileSync(large, Buffer.alloc(4 * 1024 * 1024 + 1, 0x62))
  assert.throws(() => hashWorkspaceTree(stable), /exceeds 4 MiB: large\.bin/)
  assert.deepEqual(hashWorkspaceTree(stable, ["large.bin"]), { treeHash: digest(expectedInput), fileCount: files.length }, "explicitly excluded files remain outside the receipt")
  rmSync(large)
  if (process.platform !== "win32") {
    symlinkSync(join(stable, "normal.txt"), join(stable, "link.txt"))
    assert.throws(() => hashWorkspaceTree(stable), /unsupported receipt workspace entry: link\.txt/)
    assert.deepEqual(hashWorkspaceTree(stable, ["link.txt"]), { treeHash: digest(expectedInput), fileCount: files.length }, "explicitly excluded symlinks remain outside the receipt")
  }
  const simulate = `
    const fs = require('node:fs'), {syncBuiltinESMExports} = require('node:module');
    const [root, target, mode, modulePath, outside] = process.argv.slice(1);
    const open = fs.openSync, read = fs.readSync;
    let observedFd = null, triggered = false;
    fs.openSync = function(path, ...args) {
      if (path === target && !triggered && (mode === 'symlink' || mode === 'fifo')) {
        triggered = true;
        fs.unlinkSync(target);
        if (mode === 'symlink') fs.symlinkSync(outside, target);
        else {
          const result = require('node:child_process').spawnSync('mkfifo', [target], {timeout: 30000});
          if (result.status !== 0) throw new Error('mkfifo failed');
        }
      }
      const fd = open.call(this, path, ...args);
      if (path === target) observedFd = fd;
      return fd;
    };
    fs.readSync = function(fd, ...args) {
      const count = read.call(this, fd, ...args);
      if (fd === observedFd && !triggered && (mode === 'grow' || mode === 'modify' || mode === 'replace')) {
        triggered = true;
        if (mode === 'grow') fs.appendFileSync(target, Buffer.alloc(1024));
        if (mode === 'modify') { fs.writeFileSync(target, 'changed'); fs.utimesSync(target, 1, 1); }
        if (mode === 'replace') { fs.renameSync(target, target + '.old'); fs.writeFileSync(target, 'new'); }
      }
      return count;
    };
    syncBuiltinESMExports();
    import(require('node:url').pathToFileURL(modulePath).href).then(({hashWorkspaceTree}) => {
      try { hashWorkspaceTree(root); console.error('accepted changed file'); process.exit(1); }
      catch (e) { if (!triggered || !/receipt workspace file/.test(e.message)) { console.error(e); process.exit(2); } }
    });`
  const modes = process.platform === "win32" ? ["grow", "modify"] : ["grow", "modify", "replace", "symlink", "fifo"]
  const outside = join(root, "outside.txt"); writeFileSync(outside, "outside stays unchanged")
  for (const mode of modes) {
    const dir = join(root, mode); mkdirSync(dir)
    const target = join(dir, "payload.bin")
    writeFileSync(target, mode === "grow" ? Buffer.alloc(4 * 1024 * 1024, 0x61) : Buffer.from("initial"))
    const result = spawnSync(process.execPath, ["-e", simulate, dir, target, mode, modulePath, outside], { encoding: "utf8", timeout: 30000 })
    assert.equal(result.error, undefined, `${mode}: ${result.error?.message}`)
    assert.equal(result.signal, null, `${mode}: ${result.stderr}`)
    assert.equal(result.status, 0, `${mode}: ${result.stderr}`)
    assert.equal(readFileSync(outside, "utf8"), "outside stays unchanged")
  }
  console.log(`workspace receipt hashing: compatible boundaries and ${modes.length} simulated file changes passed`)
} finally { rmSync(root, { recursive: true, force: true }) }
