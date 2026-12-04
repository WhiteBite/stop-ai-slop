#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, linkSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { countFixBytes, MAX_FIX_BYTES } from "../../skill/scripts/src/ops/file-state/fix-input.mjs"

const parent = mkdtempSync(join(tmpdir(), "slop-fix-sec-")), cli = resolve("skill/scripts/scan.mjs"), modulePath = resolve("skill/scripts/src/ops/fix.mjs")
const source = "const x = 1\n// alpha beta\n// gamma delta\nconst y = 2\n", fixed = "const x = 1\nconst y = 2\n"
function project(label) { const root = join(parent, label); mkdirSync(root); writeFileSync(join(root, "a.ts"), source); return root }
function run(root, args = ["--fix"]) { return spawnSync(process.execPath, [cli, ...args], { cwd: root, env: { ...process.env, STOP_AI_SLOP_LANG: "en" }, encoding: "utf8", timeout: 30000 }) }
function refuse(root, pattern, args = ["--fix"]) { const out = run(root, args); assert.equal(out.error, undefined, out.error?.message); assert.equal(out.status, 2, out.stderr); assert.match(out.stderr, pattern); assert.equal(readFileSync(join(root, "a.ts"), "utf8"), source) }
try {
  const root = project("normal"), target = join(root, "a.ts")
  if (process.platform !== "win32") chmodSync(target, 0o640)
  const preview = run(root, ["--fix", "--dry-run"]); assert.equal(preview.status, 0, preview.stderr); assert.match(preview.stdout, /--- a\/a.ts/); assert.equal(readFileSync(target, "utf8"), source)
  assert.equal(run(root).status, 0); assert.equal(readFileSync(target, "utf8"), fixed)
  if (process.platform !== "win32") assert.equal(statSync(target).mode & 0o7777, 0o640)
  const before = statSync(target, { bigint: true }); assert.equal(run(root).status, 0); assert.equal(statSync(target, { bigint: true }).ino, before.ino)
  const crlf = project("crlf"), crlfPath = join(crlf, "a.ts"), originalCrLf = "\ufeff" + source.replaceAll("\n", "\r\n").slice(0, -2)
  writeFileSync(crlfPath, originalCrLf); assert.equal(run(crlf).status, 0); assert.equal(readFileSync(crlfPath, "utf8"), "\ufeff" + fixed.replaceAll("\n", "\r\n").slice(0, -2))
  assert.equal(countFixBytes(MAX_FIX_BYTES - 1, 1), MAX_FIX_BYTES); assert.throws(() => countFixBytes(MAX_FIX_BYTES, 1), /256 MiB/)
  const boundary = project("boundary"), boundaryPath = join(boundary, "a.ts")
  const prefix = source + 'const payload = "', suffix = '"\n'
  const boundaryText = prefix + "x".repeat(4 * 1024 * 1024 - Buffer.byteLength(prefix + suffix)) + suffix
  assert.equal(Buffer.byteLength(boundaryText), 4 * 1024 * 1024); writeFileSync(boundaryPath, boundaryText)
  assert.equal(run(boundary).status, 0); assert.ok(readFileSync(boundaryPath, "utf8").startsWith(fixed))
  const count = project("count")
  for (let i = 0; i < 10000; i++) writeFileSync(join(count, `f${i}.ts`), "")
  refuse(count, /exceeds 10000 files/)
  const invalid = [
    ["utf8", Buffer.from([0xff]), /non-UTF-8/],
    ["utf16le", Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(source, "utf16le")]), /non-UTF-8/],
    ["utf16be", Buffer.from([0xfe, 0xff, 0x00, 0x61]), /non-UTF-8/],
    ["nul", "x".repeat(9000) + "\0", /binary/],
    ["mixed", "const x=1\r\n// alpha beta\n// gamma delta\r\n", /line endings/],
    ["cr", "const x=1\rconst y=2\n", /line endings/],
    ["large", "x".repeat(4 * 1024 * 1024 + 1), /exceeds 4 MiB/],
  ]
  for (const [label, data, pattern] of invalid) {
    const dir = project(`invalid-${label}`), file = join(dir, "z.ts"); writeFileSync(file, data)
    refuse(dir, pattern); assert.deepEqual(readFileSync(file), Buffer.isBuffer(data) ? data : Buffer.from(data))
    refuse(dir, pattern, ["--fix", "--dry-run"])
  }
  if (process.platform !== "win32") for (const kind of ["symlink", "hardlink", "fifo", "readonly"]) {
    const dir = project(`type-${kind}`), file = join(dir, "z.ts"), outside = join(parent, `outside-${kind}.ts`); writeFileSync(outside, source)
    if (kind === "symlink") symlinkSync(outside, file)
    else if (kind === "hardlink") linkSync(outside, file)
    else if (kind === "fifo") assert.equal(spawnSync("mkfifo", [file]).status, 0)
    else { writeFileSync(file, source); chmodSync(file, 0o444) }
    refuse(dir, kind === "readonly" ? /read-only/ : /symlink|single-link/)
    assert.equal(readFileSync(outside, "utf8"), source)
    if (kind === "readonly") { const p = run(dir, ["--fix", "--dry-run"]); assert.equal(p.status, 0, p.stderr); assert.equal(readFileSync(file, "utf8"), source) }
  }
  const escape = project("outside"), outside = join(parent, "outside.ts"); writeFileSync(outside, source)
  refuse(escape, /outside scan root/, ["--fix", outside]); assert.equal(readFileSync(outside, "utf8"), source)
  const badBaseline = project("baseline"), baseline = join(badBaseline, "stop-ai-slop.baseline.txt")
  writeFileSync(baseline, Buffer.from([0xff])); refuse(badBaseline, /baseline preflight.*UTF-8/); assert.deepEqual(readFileSync(baseline), Buffer.from([0xff]))
  assert.equal(run(badBaseline, ["--fix", "--dry-run"]).status, 0)
  const injection = `
    const fs = require('node:fs'), {syncBuiltinESMExports} = require('node:module');
    const [modulePath, target, other, mode] = process.argv.slice(1);
    const open = fs.openSync, write = fs.writeFileSync, read = fs.readFileSync, sync = fs.fsyncSync, rename = fs.renameSync;
    let tempFd, triggered = false;
    const isTemp = p => typeof p === 'string' && /\\.a\\.ts\\..*\\.tmp$/.test(p);
    fs.openSync = function(p, ...args) {
      if (p === target && mode === 'vanish' && !triggered) { triggered = true; rename(target, target + '.saved'); }
      if (isTemp(p) && mode === 'open') { triggered = true; throw new Error('injected open'); }
      if (isTemp(p) && mode === 'collision') { triggered = true; const fd = open(p, 'wx'); try { write(fd, 'foreign temp'); } finally { fs.closeSync(fd); } }
      const fd = open.call(this, p, ...args); if (isTemp(p)) tempFd = fd; return fd;
    };
    fs.writeFileSync = function(p, ...args) { if (p === tempFd && mode === 'write') { triggered = true; throw new Error('injected write'); } return write.call(this, p, ...args); };
    fs.fsyncSync = function(fd) {
      if (fd === tempFd && !triggered) {
        if (mode === 'sync') { triggered = true; throw new Error('injected sync'); }
        if (mode === 'change') { triggered = true; write(target, 'concurrent edit\\n'); }
        if (mode === 'later') { triggered = true; write(other, 'concurrent edit\\n'); }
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
    syncBuiltinESMExports();
    import(require('node:url').pathToFileURL(modulePath).href).then(({cmdFix}) => {
      const code = cmdFix(['.']); if (code !== 2 || !triggered) { console.error('expected refusal', code, triggered); process.exit(1); }
    });`
  const modes = ["vanish", "open", "collision", "write", "sync", "rename", "change", "replace", "later"]
  if (process.platform !== "win32") modes.push("symlink", "fifo")
  for (const mode of modes) {
    const dir = project(`inject-${mode}`), file = join(dir, "a.ts"), other = join(dir, "b.ts"); writeFileSync(other, source)
    const out = spawnSync(process.execPath, ["-e", injection, modulePath, file, other, mode], { cwd: dir, encoding: "utf8", timeout: 30000 })
    assert.equal(out.error, undefined, `${mode}: ${out.error?.message}`); assert.equal(out.status, 0, `${mode}: ${out.stderr}`)
    if (mode === "symlink") assert.ok(lstatSync(file).isSymbolicLink())
    else if (mode === "fifo") assert.ok(lstatSync(file).isFIFO())
    else if (mode === "vanish") assert.equal(existsSync(file), false)
    else assert.equal(readFileSync(file, "utf8"), mode === "change" ? "concurrent edit\n" : mode === "later" ? fixed : source, mode)
    assert.equal(readFileSync(other, "utf8"), mode === "later" ? "concurrent edit\n" : source)
    if (["replace", "vanish", "symlink", "fifo"].includes(mode)) assert.equal(readFileSync(file + ".saved", "utf8"), source)
    const temps = readdirSync(dir).filter((entry) => /^\.a\.ts\..*\.tmp$/.test(entry))
    if (mode === "collision") { assert.equal(temps.length, 1); assert.equal(readFileSync(join(dir, temps[0]), "utf8"), "foreign temp") }
    else assert.equal(temps.length, 0, `${mode}: temp remains`)
  }
  console.log("fix: bounded preflight, encodings, paths, optimistic writes and partial failure passed")
} finally { rmSync(parent, { recursive: true, force: true }) }
