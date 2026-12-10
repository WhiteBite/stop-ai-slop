#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { readPackageFile, replacePackageFile } from "../../skill/scripts/src/ops/file-state/package-file.mjs"

import { initGit, isolateGitEnvironment } from "./git-fixture.mjs"

isolateGitEnvironment()

const parent = mkdtempSync(join(tmpdir(), "slop-package-stability-"))
const cli = resolve("skill/scripts/scan.mjs"), installer = resolve("skill/scripts/src/ops/install.mjs")
const original = '{"name":"fixture"}\n'
function project(name) {
  const root = join(parent, name); initGit(root)
  writeFileSync(join(root, "package.json"), original)
  return root
}
try {
  const root = project("normal"), pkg = join(root, "package.json")
  if (process.platform !== "win32") chmodSync(pkg, 0o640)
  const result = spawnSync(process.execPath, [cli, "--install"], { cwd: root, encoding: "utf8", timeout: 30000 })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(JSON.parse(readFileSync(pkg, "utf8")).name, "fixture")
  if (process.platform !== "win32") assert.equal(statSync(pkg).mode & 0o7777, 0o640)
  if (process.platform !== "win32") {
    const readonlyRoot = project("readonly"), readonlyPkg = join(readonlyRoot, "package.json")
    chmodSync(readonlyPkg, 0o444)
    const denied = spawnSync(process.execPath, [cli, "--install"], { cwd: readonlyRoot, encoding: "utf8", timeout: 30000 })
    assert.equal(denied.status, 2); assert.match(denied.stderr, /read-only/)
    assert.equal(readFileSync(readonlyPkg, "utf8"), original)
    assert.equal(existsSync(join(readonlyRoot, ".git/hooks/pre-commit")), false)
  }
  const boundary = join(parent, "boundary.json")
  const data = `{"x":"${"a".repeat(4 * 1024 * 1024 - 8)}"}`
  assert.equal(Buffer.byteLength(data), 4 * 1024 * 1024)
  writeFileSync(boundary, data)
  const snapshot = readPackageFile(boundary)
  assert.equal(snapshot.bytes.length, 4 * 1024 * 1024)
  assert.throws(() => replacePackageFile(boundary, snapshot, data + " "), /exceeds 4 MiB/)
  assert.deepEqual(readFileSync(boundary), snapshot.bytes)
  const outputRoot = project("oversized-output"), outputPath = join(outputRoot, "package.json")
  writeFileSync(outputPath, data)
  const oversizedOutput = spawnSync(process.execPath, [cli, "--install"], { cwd: outputRoot, encoding: "utf8", timeout: 30000 })
  assert.equal(oversizedOutput.status, 2); assert.match(oversizedOutput.stderr, /updated package.json exceeds 4 MiB/)
  assert.equal(readFileSync(outputPath, "utf8"), data)
  assert.equal(existsSync(join(outputRoot, ".git/hooks/pre-commit")), false)
  writeFileSync(boundary, data + " ")
  assert.throws(() => readPackageFile(boundary), /exceeds 4 MiB/)
  const simulate = `
    const fs = require('node:fs'), {syncBuiltinESMExports} = require('node:module');
    const [modulePath, target, mode] = process.argv.slice(1);
    const open = fs.openSync, write = fs.writeFileSync, sync = fs.fsyncSync, rename = fs.renameSync;
    let temporaryFd = null, triggered = false, targetOpens = 0;
    fs.openSync = function(path, ...args) {
      if (path === target) targetOpens++;
      if (path === target && targetOpens === 5 && ['before', 'symlink', 'fifo'].includes(mode) && !triggered) {
        triggered = true; rename(target, target + '.old');
        if (mode === 'before') write(target, '{"name":"replacement"}');
        if (mode === 'symlink') fs.symlinkSync(target + '.outside', target);
        if (mode === 'fifo') {
          const made = require('node:child_process').spawnSync('mkfifo', [target], {timeout: 5000});
          if (made.status !== 0) throw new Error('mkfifo failed');
        }
      }
      const fd = open.call(this, path, ...args);
      if (typeof path === 'string' && /\\.package\\.json\\..*\\.tmp$/.test(path)) temporaryFd = fd;
      return fd;
    };
    fs.writeFileSync = function(path, ...args) {
      if (path === temporaryFd && mode === 'write' && !triggered) { triggered = true; throw new Error('injected write failure'); }
      return write.call(this, path, ...args);
    };
    fs.fsyncSync = function(fd) {
      if (fd === temporaryFd && !triggered) {
        if (mode === 'sync') { triggered = true; throw new Error('injected sync failure'); }
        if (mode === 'change') { triggered = true; write(target, '{"name":"user-edit"}'); }
        if (mode === 'replace') { triggered = true; const bytes = fs.readFileSync(target); rename(target, target + '.old'); write(target, bytes); }
      }
      return sync.call(this, fd);
    };
    fs.renameSync = function(from, to) {
      if (to === target && mode === 'rename' && !triggered) { triggered = true; throw new Error('injected rename failure'); }
      return rename.call(this, from, to);
    };
    syncBuiltinESMExports();
    import(require('node:url').pathToFileURL(modulePath).href).then(({cmdInstall}) => {
      const code = cmdInstall(false);
      if (code !== 2 || !triggered) { console.error('expected failure', code, triggered); process.exit(1); }
    });`
  const modes = ["write", "sync", "rename", "before", "change", "replace"]
  if (process.platform !== "win32") modes.push("symlink", "fifo")
  for (const mode of modes) {
    const testRoot = project(mode), path = join(testRoot, "package.json")
    writeFileSync(path + ".outside", "outside")
    const run = spawnSync(process.execPath, ["-e", simulate, installer, path, mode], { cwd: testRoot, encoding: "utf8", timeout: 30000 })
    assert.equal(run.error, undefined, `${mode}: ${run.error?.message}`)
    assert.equal(run.status, 0, `${mode}: ${run.stderr}`)
    const expected = mode === "before" ? '{"name":"replacement"}' : mode === "change" ? '{"name":"user-edit"}' : original
    if (mode === "symlink") assert.ok(lstatSync(path).isSymbolicLink())
    else if (mode === "fifo") assert.ok(lstatSync(path).isFIFO())
    else assert.equal(readFileSync(path, "utf8"), expected, `${mode}: original or external update must survive`)
    assert.equal(readFileSync(path + ".outside", "utf8"), "outside")
    assert.equal(existsSync(join(testRoot, ".git/hooks/pre-commit")), false, `${mode}: hook must not be written`)
    assert.ok(!readdirSync(testRoot).some((name) => /^\.package\.json\..*\.tmp$/.test(name)), `${mode}: temporary file left behind`)
  }
  console.log("package install: bounded stable reads, modes, injected I/O and change detection passed")
} finally { rmSync(parent, { recursive: true, force: true }) }
