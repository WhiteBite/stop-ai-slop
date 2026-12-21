#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"

const parent = mkdtempSync(join(tmpdir(), "slop-rules-stability-"))
const cli = resolve("skill/scripts/scan.mjs"), installer = resolve("skill/scripts/src/ops/install.mjs")
const paths = [".cursor/rules/stop-ai-slop.mdc", ".windsurfrules", "CONVENTIONS.md", ".clinerules", ".devin/rules/stop-ai-slop.md", ".github/copilot-instructions.md"]
const original = "# Team instructions\nKeep these.\n"
function project(name) { const root = join(parent, name); mkdirSync(root); return root }
function put(root, rel, contents) { const path = join(root, rel); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, contents); return path }
function run(root) { return spawnSync(process.execPath, [cli, "--install-rules"], { cwd: root, encoding: "utf8", timeout: 30000, env: { ...process.env, STOP_AI_SLOP_LANG: "ru" } }) }
function missingOthers(root, rel) { for (const other of paths) if (other !== rel) assert.equal(existsSync(join(root, other)), false, `${rel}: ${other} written`) }
try {
  for (const [index, rel] of paths.entries()) {
    const root = project(`oversize-${index}`), file = put(root, rel, "x".repeat(4 * 1024 * 1024 + 1))
    const result = run(root); assert.equal(result.error, undefined, result.error?.message); assert.equal(result.status, 2, result.stderr)
    assert.match(result.stderr, /exceeds 4 MiB/); assert.equal(statSync(file).size, 4 * 1024 * 1024 + 1); missingOthers(root, rel)
    const badRoot = project(`invalid-${index}`), bytes = Buffer.from([0x61, 0xff, 0x0a]), badFile = put(badRoot, rel, bytes)
    const bad = run(badRoot); assert.equal(bad.status, 0, bad.stderr); assert.match(bad.stdout, /не UTF-8/); assert.deepEqual(readFileSync(badFile), bytes)
  }
  const boundary = project("boundary"), boundaryFile = put(boundary, paths[0], "x".repeat(4 * 1024 * 1024))
  assert.equal(run(boundary).status, 0); assert.equal(statSync(boundaryFile).size, 4 * 1024 * 1024)
  const expanded = project("expanded"), expandedFile = put(expanded, paths[5], "x".repeat(4 * 1024 * 1024))
  const tooLarge = run(expanded); assert.equal(tooLarge.status, 2); assert.match(tooLarge.stderr, /updated .* exceeds 4 MiB/)
  assert.equal(statSync(expandedFile).size, 4 * 1024 * 1024); missingOthers(expanded, paths[5])
  const binary = project("nul-input"), binaryFile = put(binary, paths[5], "text\0binary\n")
  assert.equal(run(binary).status, 0); assert.equal(readFileSync(binaryFile, "utf8"), "text\0binary\n")
  const manyLines = project("many-lines"), lines = "\n".repeat(512 * 1024) + "x"
  const linesFile = put(manyLines, paths[5], lines), linesResult = run(manyLines)
  assert.equal(linesResult.error, undefined, linesResult.error?.message); assert.equal(linesResult.status, 0)
  assert.ok(readFileSync(linesFile, "utf8").startsWith(lines + "\n\n"))
  const trailing = project("trailing"), trailingPrefix = "# Team\n\n\n\n"
  const trailingFile = put(trailing, paths[5], trailingPrefix); assert.equal(run(trailing).status, 0)
  assert.ok(readFileSync(trailingFile, "utf8").startsWith(trailingPrefix + "<!-- >>>"))
  const ordinary = project("ordinary"), prefix = "\ufeff# Team\r\nKeep this.\r\n", ordinaryFile = put(ordinary, paths[5], prefix)
  if (process.platform !== "win32") chmodSync(ordinaryFile, 0o640)
  assert.equal(run(ordinary).status, 0)
  const written = readFileSync(ordinaryFile, "utf8"); assert.ok(written.startsWith(prefix)); assert.match(written, /<!-- >>> stop-ai-slop >>> -->/)
  if (process.platform !== "win32") assert.equal(statSync(ordinaryFile).mode & 0o7777, 0o640)
  const before = statSync(ordinaryFile, { bigint: true }); assert.equal(run(ordinary).status, 0)
  const after = statSync(ordinaryFile, { bigint: true }); assert.equal(readFileSync(ordinaryFile, "utf8"), written)
  assert.equal(before.ino, after.ino); assert.equal(before.mtimeNs, after.mtimeNs)
  if (process.platform !== "win32") {
    const readonly = project("readonly"), file = put(readonly, paths[5], original); chmodSync(file, 0o444)
    const result = run(readonly); assert.equal(result.status, 2); assert.match(result.stderr, /read-only/)
    assert.equal(readFileSync(file, "utf8"), original); missingOthers(readonly, paths[5])
    const foreign = project("readonly-foreign"), foreignFile = put(foreign, paths[0], "user rules\n"); chmodSync(foreignFile, 0o444)
    assert.equal(run(foreign).status, 0); assert.equal(readFileSync(foreignFile, "utf8"), "user rules\n")
  }
  const injected = `
    const fs = require('node:fs'), path = require('node:path'), {syncBuiltinESMExports} = require('node:module');
    const [modulePath, target, mode] = process.argv.slice(1);
    const open = fs.openSync, write = fs.writeFileSync, sync = fs.fsyncSync, rename = fs.renameSync, link = fs.linkSync;
    let tempFd, triggered = false;
    const isTemp = p => typeof p === 'string' && path.dirname(p) === path.dirname(target) && path.basename(p).startsWith('.' + path.basename(target) + '.') && p.endsWith('.tmp');
    fs.openSync = function(p, ...args) {
      if (isTemp(p) && mode === 'open') { triggered = true; throw new Error('injected open'); }
      if (isTemp(p) && mode === 'collision') { triggered = true; const fd = open(p, 'wx'); try { write(fd, 'foreign temp'); } finally { fs.closeSync(fd); } }
      if (p === target && (mode === 'open-symlink' || mode === 'open-fifo') && !triggered) {
        triggered = true; rename(target, target + '.old');
        if (mode === 'open-symlink') fs.symlinkSync(target + '.old', target);
        else if (require('node:child_process').spawnSync('mkfifo', [target]).status !== 0) throw new Error('mkfifo failed');
      }
      const fd = open.call(this, p, ...args); if (isTemp(p)) tempFd = fd; return fd;
    };
    fs.writeFileSync = function(p, ...args) {
      if (p === tempFd && mode === 'write') { triggered = true; throw new Error('injected write'); }
      return write.call(this, p, ...args);
    };
    fs.fsyncSync = function(fd) {
      if (fd === tempFd && !triggered) {
        if (mode === 'sync') { triggered = true; throw new Error('injected sync'); }
        if (mode === 'change') { triggered = true; write(target, 'concurrent user edit\\n'); }
        if (mode === 'replace') { triggered = true; const bytes = fs.readFileSync(target); rename(target, target + '.old'); write(target, bytes); }
        if (mode === 'chmod') { triggered = true; fs.chmodSync(target, 0o400); }
        if (mode === 'symlink' || mode === 'fifo') {
          triggered = true; rename(target, target + '.old');
          if (mode === 'symlink') fs.symlinkSync(target + '.old', target);
          else if (require('node:child_process').spawnSync('mkfifo', [target]).status !== 0) throw new Error('mkfifo failed');
        }
      }
      return sync.call(this, fd);
    };
    fs.renameSync = function(from, to) {
      if (to === target && mode === 'rename') { triggered = true; throw new Error('injected rename'); }
      return rename.call(this, from, to);
    };
    fs.linkSync = function(from, to) {
      if (to === target && mode === 'appears') { triggered = true; write(target, 'concurrent creation\\n'); }
      if (to === target && mode === 'link') { triggered = true; throw new Error('injected link'); }
      return link.call(this, from, to);
    };
    syncBuiltinESMExports();
    import(require('node:url').pathToFileURL(modulePath).href).then(({cmdInstallRules}) => {
      const code = cmdInstallRules();
      if (code !== 2 || !triggered) { console.error('expected failure', code, triggered); process.exit(1); }
    });`
  const existingModes = ["open", "write", "sync", "rename", "change", "replace"]
  if (process.platform !== "win32") existingModes.push("chmod", "symlink", "fifo", "open-symlink", "open-fifo")
  const cases = [...existingModes.map((mode) => ({ mode, rel: paths[5], existing: true })),
    ...["open", "collision", "sync", "appears", "link"].map((mode) => ({ mode, rel: paths[0], existing: false })),
    { mode: "appears", rel: paths[5], existing: false }]
  for (const [index, { mode, rel, existing }] of cases.entries()) {
    const root = project(`inject-${index}`), target = join(root, rel)
    mkdirSync(dirname(target), { recursive: true }); if (existing) writeFileSync(target, original)
    const result = spawnSync(process.execPath, ["-e", injected, installer, target, mode], { cwd: root, encoding: "utf8", timeout: 30000 })
    assert.equal(result.error, undefined, `${index}: ${result.error?.message}`); assert.equal(result.status, 0, `${index}: ${result.stderr}`)
    if (["open-symlink", "symlink"].includes(mode)) assert.ok(lstatSync(target).isSymbolicLink())
    else if (["open-fifo", "fifo"].includes(mode)) assert.ok(lstatSync(target).isFIFO())
    else if (mode === "appears") assert.equal(readFileSync(target, "utf8"), "concurrent creation\n")
    else if (!existing) assert.equal(existsSync(target), false)
    else assert.equal(readFileSync(target, "utf8"), mode === "change" ? "concurrent user edit\n" : original)
    // applyInstallPlans rolls back applied writes, so earlier created targets must be absent after any failure.
    for (const earlier of paths.slice(0, 5)) if (earlier !== rel) assert.equal(existsSync(join(root, earlier)), false, `${index}: ${earlier}`)
    const temps = readdirSync(dirname(target)).filter((name) => name.startsWith(`.${basename(target)}.`) && name.endsWith(".tmp"))
    if (mode === "collision") { assert.equal(temps.length, 1); assert.equal(readFileSync(join(dirname(target), temps[0]), "utf8"), "foreign temp") }
    else assert.equal(temps.length, 0, `${index}: temp remains`)
  }
  console.log("rules: bounded preflight, exclusive creation, snapshots and partial failures passed")
} finally { rmSync(parent, { recursive: true, force: true }) }
