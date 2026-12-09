#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

const parent = mkdtempSync(join(tmpdir(), "slop-hook-stability-"))
const cli = resolve("skill/scripts/scan.mjs"), installer = resolve("skill/scripts/src/ops/install.mjs")
const paths = [".codex/hooks.json", ".devin/hooks.v1.json", ".github/hooks/stop-ai-slop.json", ".claude/settings.json"]
const original = '{"team":"preserve"}\n'
function project(name) { const root = join(parent, name); mkdirSync(root); return root }
function put(root, rel, contents) { const path = join(root, rel); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, contents); return path }
function run(root) { return spawnSync(process.execPath, [cli, "--install-hooks", "--epistemic", "--allow-local-paths"], { cwd: root, encoding: "utf8", timeout: 30000 }) }
function missingOthers(root, rel) { for (const other of paths) if (other !== rel) assert.equal(existsSync(join(root, other)), false, `${rel}: ${other} written`) }
try {
  for (const [index, rel] of paths.entries()) {
    const root = project(`oversize-${index}`), file = put(root, rel, "x".repeat(4 * 1024 * 1024 + 1))
    const result = run(root)
    assert.equal(result.error, undefined, result.error?.message); assert.equal(result.status, 2, result.stderr)
    assert.match(result.stderr, /exceeds 4 MiB/); assert.equal(statSync(file).size, 4 * 1024 * 1024 + 1)
    missingOthers(root, rel)
  }
  const boundary = project("boundary"), boundaryFile = put(boundary, paths[0], "x".repeat(4 * 1024 * 1024))
  assert.equal(run(boundary).status, 0); assert.equal(statSync(boundaryFile).size, 4 * 1024 * 1024)
  const output = project("output"), data = `{"x":"${"a".repeat(4 * 1024 * 1024 - 8)}"}`
  const outputFile = put(output, paths[0], data)
  assert.equal(Buffer.byteLength(data), 4 * 1024 * 1024)
  const outputResult = run(output); assert.equal(outputResult.status, 2); assert.match(outputResult.stderr, /updated .* exceeds 4 MiB/)
  assert.equal(readFileSync(outputFile, "utf8"), data); missingOthers(output, paths[0])
  if (process.platform !== "win32") {
    for (const [index, rel] of [paths[0], paths[1], paths[3]].entries()) {
      const root = project(`readonly-${index}`), file = put(root, rel, original); chmodSync(file, 0o444)
      const result = run(root); assert.equal(result.status, 2); assert.match(result.stderr, /read-only/)
      assert.equal(readFileSync(file, "utf8"), original); missingOthers(root, rel)
    }
    const root = project("mode"), file = put(root, paths[0], original); chmodSync(file, 0o640)
    assert.equal(run(root).status, 0); assert.equal(statSync(file).mode & 0o7777, 0o640)
  }
  const injected = `
    const fs = require('node:fs'), {syncBuiltinESMExports} = require('node:module');
    const [modulePath, target, other, mode] = process.argv.slice(1);
    const open = fs.openSync, write = fs.writeFileSync, sync = fs.fsyncSync, rename = fs.renameSync, link = fs.linkSync;
    let tempFd, triggered = false;
    const isTemp = p => typeof p === 'string' && /\\.hooks\\.json\\..*\\.tmp$/.test(p) && p.includes('.codex');
    fs.openSync = function(path, ...args) {
      if (isTemp(path) && mode === 'open') { triggered = true; throw new Error('injected open'); }
      if (isTemp(path) && mode === 'collision') { triggered = true; const fd = open(path, 'wx'); try { write(fd, 'foreign temp'); } finally { fs.closeSync(fd); } }
      if (path === target && (mode === 'open-symlink' || mode === 'open-fifo') && !triggered) {
        triggered = true; rename(target, target + '.old');
        if (mode === 'open-symlink') fs.symlinkSync(target + '.old', target);
        else if (require('node:child_process').spawnSync('mkfifo', [target]).status !== 0) throw new Error('mkfifo failed');
      }
      const fd = open.call(this, path, ...args); if (isTemp(path)) tempFd = fd; return fd;
    };
    fs.writeFileSync = function(path, ...args) {
      if (path === tempFd && mode === 'write') { triggered = true; throw new Error('injected write'); }
      return write.call(this, path, ...args);
    };
    fs.fsyncSync = function(fd) {
      if (fd === tempFd && !triggered) {
        if (mode === 'sync') { triggered = true; throw new Error('injected sync'); }
        if (mode === 'change') { triggered = true; write(target, '{"team":"user edit"}'); }
        if (mode === 'replace') { triggered = true; const bytes = fs.readFileSync(target); rename(target, target + '.old'); write(target, bytes); }
        if (mode === 'chmod') { triggered = true; fs.chmodSync(target, 0o400); }
        if (mode === 'symlink' || mode === 'fifo') {
          triggered = true; rename(target, target + '.old');
          if (mode === 'symlink') fs.symlinkSync(target + '.old', target);
          else if (require('node:child_process').spawnSync('mkfifo', [target]).status !== 0) throw new Error('mkfifo failed');
        }
        if (mode === 'later' || mode === 'later-create') { triggered = true; write(other, '{"team":"later edit"}'); }
      }
      return sync.call(this, fd);
    };
    fs.renameSync = function(from, to) {
      if (to === target && mode === 'rename') { triggered = true; throw new Error('injected rename'); }
      return rename.call(this, from, to);
    };
    fs.linkSync = function(from, to) {
      if (to === target && mode === 'appears') { triggered = true; write(target, '{"team":"concurrent"}'); }
      if (to === target && mode === 'link') { triggered = true; throw new Error('injected link'); }
      return link.call(this, from, to);
    };
    syncBuiltinESMExports();
    import(require('node:url').pathToFileURL(modulePath).href).then(({cmdInstallHooks}) => {
      const code = cmdInstallHooks(true, { allowLocalPaths: true });
      if (code !== 2 || !triggered) { console.error('expected failure', code, triggered); process.exit(1); }
    });`
  const modes = ["open", "collision", "write", "sync", "rename", "change", "replace", "appears", "link", "later", "later-create"]
  if (process.platform !== "win32") modes.push("chmod", "symlink", "fifo", "open-symlink", "open-fifo")
  for (const mode of modes) {
    const root = project(`inject-${mode}`), target = join(root, paths[0]), other = join(root, paths[1])
    mkdirSync(dirname(target), { recursive: true }); mkdirSync(dirname(other), { recursive: true })
    if (mode !== "later-create") put(root, paths[1], original)
    if (!["appears", "link", "later", "later-create"].includes(mode)) writeFileSync(target, original)
    const result = spawnSync(process.execPath, ["-e", injected, installer, target, other, mode], { cwd: root, encoding: "utf8", timeout: 30000 })
    assert.equal(result.error, undefined, `${mode}: ${result.error?.message}`); assert.equal(result.status, 0, `${mode}: ${result.stderr}`)
    if (mode === "link") assert.equal(existsSync(target), false)
    else if (mode === "symlink" || mode === "open-symlink") assert.ok(lstatSync(target).isSymbolicLink())
    else if (mode === "fifo" || mode === "open-fifo") assert.ok(lstatSync(target).isFIFO())
    else if (mode === "later" || mode === "later-create") assert.equal(existsSync(target), false, "created hook config rolled back")
    else assert.equal(readFileSync(target, "utf8"), mode === "appears" ? '{"team":"concurrent"}' : mode === "change" ? '{"team":"user edit"}' : original, mode)
    assert.equal(readFileSync(other, "utf8"), ["later", "later-create"].includes(mode) ? '{"team":"later edit"}' : original)
    assert.equal(existsSync(join(root, paths[2])), false); assert.equal(existsSync(join(root, paths[3])), false)
    const temps = readdirSync(dirname(target)).filter((name) => /^\.hooks\.json\..*\.tmp$/.test(name))
    if (mode === "collision") {
      assert.equal(temps.length, 1); assert.equal(readFileSync(join(dirname(target), temps[0]), "utf8"), "foreign temp")
    } else assert.equal(temps.length, 0, `${mode}: temporary file remains`)
  }
  console.log("hook configs: bounded preflight, exclusive creation, snapshots and partial failures passed")
} finally { rmSync(parent, { recursive: true, force: true }) }
