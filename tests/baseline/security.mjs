#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, linkSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { commitBaseline } from "../../skill/scripts/src/ops/file-state/baseline-storage.mjs"

const parent = mkdtempSync(join(tmpdir(), "slop-baseline-sec-")), cli = resolve("skill/scripts/scan.mjs"), modulePath = resolve("skill/scripts/src/runtime/cli.mjs")
const name = "stop-ai-slop.baseline.txt", source = "const x = 1\n// alpha beta\n// gamma delta\nconst y = 2\n", old = "# user baseline\nold.ts:2\n"
function project(label, initial = old) { const root = join(parent, label); mkdirSync(root); writeFileSync(join(root, "a.ts"), source); if (initial !== null) writeFileSync(join(root, name), initial); return root }
function run(root, mode) { return spawnSync(process.execPath, [cli, mode], { cwd: root, env: { ...process.env, STOP_AI_SLOP_LANG: "en" }, encoding: "utf8", timeout: 30000 }) }
function refused(root, mode, pattern) { const out = run(root, mode); assert.equal(out.error, undefined, out.error?.message); assert.equal(out.status, 2, out.stderr); assert.match(out.stderr, pattern); assert.equal(readFileSync(join(root, "a.ts"), "utf8"), source) }
try {
  const normal = project("normal", null), path = join(normal, name)
  assert.equal(run(normal, "--baseline-write").status, 0); assert.match(readFileSync(path, "utf8"), /^# slop-gate baseline v2:/)
  const before = readFileSync(path), info = statSync(path, { bigint: true })
  assert.equal(run(normal, "--baseline-write").status, 0); assert.deepEqual(readFileSync(path), before); assert.equal(statSync(path, { bigint: true }).ino, info.ino)
  writeFileSync(path, readFileSync(path, "utf8") + "missing.ts:4\nfp:deadbeef\n")
  assert.equal(run(normal, "--baseline-prune").status, 0); assert.doesNotMatch(readFileSync(path, "utf8"), /deadbeef/)
  writeFileSync(path, "# legacy\na.ts:2\nmissing.ts:4\n")
  assert.equal(run(normal, "--baseline-prune").status, 0); assert.match(readFileSync(path, "utf8"), /a.ts:2/); assert.doesNotMatch(readFileSync(path, "utf8"), /missing/)
  const empty = project("oversized-output", null)
  assert.throws(() => commitBaseline(empty, null, "x".repeat(4 * 1024 * 1024 + 1)), /exceeds 4 MiB/); assert.equal(existsSync(join(empty, name)), false)
  for (const mode of ["--baseline-write", "--baseline-prune"]) for (const kind of ["invalid", "nul", "large", "directory", ...(process.platform === "win32" ? [] : ["fifo", "symlink", "hardlink", "readonly"])]) {
    const root = project(`${mode.slice(2)}-${kind}`, null), target = join(root, name), outside = join(root, "outside")
    writeFileSync(outside, "outside\n")
    if (kind === "invalid") writeFileSync(target, Buffer.from([0xff]))
    else if (kind === "nul") writeFileSync(target, "hello\0world")
    else if (kind === "large") writeFileSync(target, "x".repeat(4 * 1024 * 1024 + 1))
    else if (kind === "directory") mkdirSync(target)
    else if (kind === "fifo") assert.equal(spawnSync("mkfifo", [target]).status, 0)
    else if (kind === "symlink") symlinkSync(outside, target)
    else if (kind === "hardlink") linkSync(outside, target)
    else { writeFileSync(target, old); chmodSync(target, 0o444) }
    refused(root, mode, /baseline (preflight|write) failed/)
    assert.equal(readFileSync(outside, "utf8"), "outside\n")
    if (kind === "invalid") assert.deepEqual(readFileSync(target), Buffer.from([0xff]))
    if (kind === "nul") assert.equal(readFileSync(target, "utf8"), "hello\0world")
    if (kind === "readonly") assert.equal(readFileSync(target, "utf8"), old)
  }
  if (process.platform !== "win32") {
    const root = project("permissions"), target = join(root, name); chmodSync(target, 0o640)
    assert.equal(run(root, "--baseline-write").status, 0); assert.equal(statSync(target).mode & 0o7777, 0o640)
  }
  const injection = `
    const fs = require('node:fs'), {syncBuiltinESMExports} = require('node:module');
    const [modulePath, target, source, mode] = process.argv.slice(1);
    const open = fs.openSync, write = fs.writeFileSync, read = fs.readFileSync, sync = fs.fsyncSync, rename = fs.renameSync, link = fs.linkSync;
    let tempFd, triggered = false;
    const isTemp = p => typeof p === 'string' && /\\.stop-ai-slop\\.baseline\\.txt\\..*\\.tmp$/.test(p);
    fs.openSync = function(p, ...args) {
      if (p === target && mode === 'vanish' && !triggered) { triggered = true; rename(target, target + '.saved'); }
      if (isTemp(p) && mode === 'open') { triggered = true; throw new Error('injected open'); }
      if (isTemp(p) && mode === 'collision') { triggered = true; const fd = open(p, 'wx'); try { write(fd, 'foreign temp'); } finally { fs.closeSync(fd); } }
      const fd = open.call(this, p, ...args); if (isTemp(p)) tempFd = fd; return fd;
    };
    fs.readFileSync = function(p, ...args) {
      if (p === source && mode === 'noop-change' && !triggered) { triggered = true; write(target, '# concurrent baseline\\n'); }
      return read.call(this, p, ...args);
    };
    fs.writeFileSync = function(p, ...args) {
      if (p === tempFd && mode === 'write') { triggered = true; throw new Error('injected write'); }
      return write.call(this, p, ...args);
    };
    fs.fsyncSync = function(fd) {
      if (fd === tempFd && !triggered) {
        if (mode === 'sync') { triggered = true; throw new Error('injected sync'); }
        if (mode === 'change') { triggered = true; write(target, '# concurrent baseline\\n'); }
        if (mode === 'replace') { triggered = true; const bytes = read(target); rename(target, target + '.saved'); write(target, bytes); }
        if (mode === 'symlink' || mode === 'fifo') {
          triggered = true; rename(target, target + '.saved');
          if (mode === 'symlink') fs.symlinkSync(target + '.saved', target);
          else if (require('node:child_process').spawnSync('mkfifo', [target]).status !== 0) throw new Error('mkfifo failed');
        }
      }
      return sync.call(this, fd);
    };
    fs.renameSync = function(from, to) { if (to === target && mode === 'rename') { triggered = true; throw new Error('injected rename'); } return rename.call(this, from, to); };
    fs.linkSync = function(from, to) {
      if (to === target && mode === 'appears') { triggered = true; write(target, '# concurrent baseline\\n'); }
      if (to === target && mode === 'link') { triggered = true; throw new Error('injected link'); }
      return link.call(this, from, to);
    };
    syncBuiltinESMExports();
    import(require('node:url').pathToFileURL(modulePath).href).then(({cmdScan}) => {
      const code = cmdScan([source], {writeBaseline: true});
      if (code !== 2 || !triggered) { console.error('expected refusal', code, triggered); process.exit(1); }
    });`
  const modes = ["vanish", "open", "collision", "write", "sync", "rename", "change", "replace", "noop-change", "appears", "link"]
  if (process.platform !== "win32") modes.push("symlink", "fifo")
  for (const mode of modes) {
    const root = project(`inject-${mode}`, ["appears", "link"].includes(mode) ? null : old), target = join(root, name), src = join(root, "a.ts")
    if (mode === "noop-change") assert.equal(run(root, "--baseline-write").status, 0)
    const out = spawnSync(process.execPath, ["-e", injection, modulePath, target, src, mode], { cwd: root, encoding: "utf8", timeout: 30000 })
    assert.equal(out.error, undefined, `${mode}: ${out.error?.message}`); assert.equal(out.status, 0, `${mode}: ${out.stderr}`)
    if (mode === "symlink") assert.ok(lstatSync(target).isSymbolicLink())
    else if (mode === "fifo") assert.ok(lstatSync(target).isFIFO())
    else if (mode === "link" || mode === "vanish") assert.equal(existsSync(target), false)
    else assert.equal(readFileSync(target, "utf8"), ["appears", "change", "noop-change"].includes(mode) ? "# concurrent baseline\n" : old, mode)
    if (["replace", "vanish", "symlink", "fifo"].includes(mode)) assert.equal(readFileSync(target + ".saved", "utf8"), old)
    const temps = readdirSync(root).filter((entry) => entry.startsWith(`.${name}.`) && entry.endsWith(".tmp"))
    if (mode === "collision") { assert.equal(temps.length, 1); assert.equal(readFileSync(join(root, temps[0]), "utf8"), "foreign temp") }
    else assert.equal(temps.length, 0, `${mode}: temporary file remains`)
  }
  console.log("baseline: bounded preflight, write/prune, exclusive creation and injected failures passed")
} finally { rmSync(parent, { recursive: true, force: true }) }
