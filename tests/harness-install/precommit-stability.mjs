#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, linkSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

import { initGit, isolateGitEnvironment } from "./git-fixture.mjs"

isolateGitEnvironment()

const temp = mkdtempSync(join(tmpdir(), "slop-precommit-stability-"))
const cli = resolve("skill/scripts/scan.mjs"), installer = resolve("skill/scripts/src/ops/install.mjs")
const original = "#!/bin/sh\necho original\n", pkg = '{"name":"fixture"}\n'
function project(name, initial = original) {
  const root = join(temp, name), hook = join(root, ".git/hooks/pre-commit")
  initGit(root); writeFileSync(join(root, "package.json"), pkg)
  if (initial !== null) writeFileSync(hook, initial)
  return { root, hook, packagePath: join(root, "package.json") }
}
function run(root) { return spawnSync(process.execPath, [cli, "--install"], { cwd: root, encoding: "utf8", timeout: 30000 }) }
function untouched(test, diagnostic) {
  const result = run(test.root)
  assert.equal(result.error, undefined, result.error?.message)
  assert.equal(result.status, 2, result.stderr)
  assert.match(result.stderr, diagnostic)
  assert.equal(readFileSync(test.packagePath, "utf8"), pkg)
}
try {
  const normal = project("normal")
  assert.equal(run(normal.root).status, 0)
  const bytes = readFileSync(normal.hook), before = statSync(normal.hook, { bigint: true })
  assert.equal(run(normal.root).status, 0)
  const after = statSync(normal.hook, { bigint: true })
  assert.deepEqual(readFileSync(normal.hook), bytes)
  assert.equal(before.ino, after.ino); assert.equal(before.mtimeNs, after.mtimeNs)
  const exact = project("exact")
  const content = readFileSync(normal.hook, "utf8")
  const sized = "#" + "a".repeat(4 * 1024 * 1024 - Buffer.byteLength(content) - 2) + "\n" + content
  assert.equal(Buffer.byteLength(sized), 4 * 1024 * 1024)
  writeFileSync(exact.hook, sized)
  if (process.platform !== "win32") chmodSync(exact.hook, 0o700)
  assert.equal(run(exact.root).status, 0); assert.equal(readFileSync(exact.hook, "utf8"), sized)
  const invalid = project("invalid", Buffer.from([0xff, 0xfe, 0x61]))
  untouched(invalid, /not valid UTF-8/); assert.deepEqual(readFileSync(invalid.hook), Buffer.from([0xff, 0xfe, 0x61]))
  const nul = project("nul-input", "#!/bin/sh\n\0echo hello\n")
  untouched(nul, /contains NUL/); assert.equal(readFileSync(nul.hook, "utf8"), "#!/bin/sh\n\0echo hello\n")
  const big = project("big", "a".repeat(4 * 1024 * 1024 + 1))
  untouched(big, /exceeds 4 MiB/); assert.equal(statSync(big.hook).size, 4 * 1024 * 1024 + 1)
  const expanded = project("expanded", "a".repeat(4 * 1024 * 1024))
  untouched(expanded, /updated pre-commit exceeds 4 MiB/); assert.equal(statSync(expanded.hook).size, 4 * 1024 * 1024)
  if (process.platform !== "win32") {
    const readonly = project("readonly"); chmodSync(readonly.hook, 0o444)
    untouched(readonly, /read-only/); assert.equal(readFileSync(readonly.hook, "utf8"), original)
    const hard = project("hard"), outside = join(temp, "outside"); writeFileSync(outside, original)
    rmSync(hard.hook); linkSync(outside, hard.hook); untouched(hard, /regular single-link/)
    assert.equal(readFileSync(outside, "utf8"), original)
    const sym = project("sym"); rmSync(sym.hook); symlinkSync(outside, sym.hook)
    untouched(sym, /symlink/); assert.equal(readFileSync(outside, "utf8"), original)
    const fifo = project("fifo"); rmSync(fifo.hook)
    assert.equal(spawnSync("mkfifo", [fifo.hook]).status, 0)
    untouched(fifo, /regular single-link/)
  }
  const injected = `
    const fs = require('node:fs'), {syncBuiltinESMExports} = require('node:module');
    const [modulePath, hook, pkg, mode] = process.argv.slice(1);
    const open = fs.openSync, write = fs.writeFileSync, sync = fs.fsyncSync, rename = fs.renameSync, link = fs.linkSync;
    let tempFd, triggered = false;
    const isTemp = p => typeof p === 'string' && /\\.pre-commit\\..*\\.tmp$/.test(p);
    fs.openSync = function(path, ...args) {
      if (isTemp(path) && mode === 'open') { triggered = true; throw new Error('injected open'); }
      const fd = open.call(this, path, ...args); if (isTemp(path)) tempFd = fd; return fd;
    };
    fs.writeFileSync = function(path, ...args) {
      if (path === tempFd && mode === 'write') { triggered = true; throw new Error('injected write'); }
      return write.call(this, path, ...args);
    };
    fs.fsyncSync = function(fd) {
      if (fd === tempFd && !triggered) {
        if (mode === 'sync') { triggered = true; throw new Error('injected sync'); }
        if (mode === 'change') { triggered = true; write(hook, '#!/bin/sh\\necho user edit\\n'); }
        if (mode === 'replace') { triggered = true; const bytes = fs.readFileSync(hook); rename(hook, hook + '.old'); write(hook, bytes); }
        if (mode === 'symlink' || mode === 'fifo') {
          triggered = true; rename(hook, hook + '.old');
          if (mode === 'symlink') fs.symlinkSync(hook + '.old', hook);
          else if (require('node:child_process').spawnSync('mkfifo', [hook]).status !== 0) throw new Error('mkfifo failed');
        }
        if (mode === 'chmod') { triggered = true; fs.chmodSync(hook, 0o400); }
      }
      return sync.call(this, fd);
    };
    fs.renameSync = function(from, to) {
      if (to === pkg && (mode === 'package-change' || mode === 'noop-change')) { triggered = true; write(hook, '#!/bin/sh\\necho user edit\\n'); }
      if (to === hook && mode === 'rename') { triggered = true; throw new Error('injected rename'); }
      return rename.call(this, from, to);
    };
    fs.linkSync = function(from, to) {
      if (to === hook && mode === 'appears') { triggered = true; write(hook, '#!/bin/sh\\necho concurrent\\n'); }
      if (to === hook && mode === 'link') { triggered = true; throw new Error('injected link'); }
      return link.call(this, from, to);
    };
    syncBuiltinESMExports();
    import(require('node:url').pathToFileURL(modulePath).href).then(({cmdInstall}) => {
      const code = cmdInstall(false);
      if (code !== 2 || !triggered) { console.error('expected failure', code, triggered); process.exit(1); }
    });`
  const modes = ["open", "write", "sync", "rename", "change", "replace", "package-change", "noop-change", "appears", "link"]
  if (process.platform !== "win32") modes.push("symlink", "fifo", "chmod")
  for (const mode of modes) {
    const t = project(`inject-${mode}`, ["appears", "link"].includes(mode) ? null : mode === "noop-change" ? content : original)
    if (mode === "noop-change" && process.platform !== "win32") chmodSync(t.hook, 0o700)
    const result = spawnSync(process.execPath, ["-e", injected, installer, t.hook, t.packagePath, mode], { cwd: t.root, encoding: "utf8", timeout: 30000 })
    assert.equal(result.error, undefined, `${mode}: ${result.error?.message}`)
    assert.equal(result.status, 0, `${mode}: ${result.stderr}`)
    if (mode === "link") assert.equal(existsSync(t.hook), false)
    else if (mode === "symlink") assert.ok(lstatSync(t.hook).isSymbolicLink())
    else if (mode === "fifo") assert.ok(lstatSync(t.hook).isFIFO())
    else {
      const expected = mode === "appears" ? "#!/bin/sh\necho concurrent\n" : ["change", "package-change", "noop-change"].includes(mode) ? "#!/bin/sh\necho user edit\n" : original
      assert.equal(readFileSync(t.hook, "utf8"), expected, mode)
    }
    assert.equal(JSON.parse(readFileSync(t.packagePath, "utf8")).name, "fixture")
    assert.ok(JSON.parse(readFileSync(t.packagePath, "utf8")).scripts["stop-ai-slop"], `${mode}: package update is intentionally not rolled back`)
    assert.ok(!readdirSync(dirname(t.hook)).some((name) => /^\.pre-commit\..*\.tmp$/.test(name)), `${mode}: temporary file remains`)
  }
  console.log("pre-commit: bounded reads, no-op, safe creation and injected failure/change paths passed")
} finally { rmSync(temp, { recursive: true, force: true }) }
