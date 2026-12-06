#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"
import { recordBlock, recordPass } from "../../skill/scripts/src/gate/spinner.mjs"
import { appendAudit } from "../../skill/scripts/src/gate/audit.mjs"

const parent = mkdtempSync(join(tmpdir(), "slop-hook-state-")), cli = resolve("skill/scripts/scan.mjs"), spinner = resolve("skill/scripts/src/gate/spinner.mjs"), audit = resolve("skill/scripts/src/gate/audit.mjs")
const env = { ...process.env, STOP_AI_SLOP_LANG: "en" }; delete env.STOP_AI_SLOP_NO_BREAKER
const mk = (name) => { const p = join(parent, name); mkdirSync(p); return p }
const block = (path, file = join(parent, "src.ts")) => recordBlock(file, ["multi-line-comment"], { statePath: path, now: 1000000 })
try {
  const normal = mk("normal"), state = join(normal, "state.json"), log = join(normal, "audit.jsonl"), source = join(normal, "src.ts")
  assert.equal(block(state, source).count, 1); assert.equal(block(state, source).count, 2); assert.equal(block(state, source).tripped, true)
  recordPass(source, { statePath: state, now: 1000000 }); assert.equal(block(state, source).count, 1)
  if (process.platform !== "win32") assert.equal(statSync(state).mode & 0o777, 0o600)
  appendAudit({ verdict: "passed", filePath: "😀.ts" }, log); appendAudit({ verdict: "blocked", filePath: "other.ts" }, log)
  assert.equal(readFileSync(log, "utf8").trim().split("\n").length, 2)
  if (process.platform !== "win32") assert.equal(statSync(log).mode & 0o777, 0o600)
  const kinds = ["invalid", "duplicate", "nul", "large", "directory", "foreign", ...(process.platform === "win32" ? [] : ["fifo", "symlink", "hardlink", "readonly"])]
  for (const kind of kinds) {
    const root = mk(`fixture-${kind}`), outside = join(root, "outside.txt"), a = join(root, "audit"), s = join(root, "breaker"); writeFileSync(outside, "foreign\n")
    for (const [p, type] of [[a, "audit"], [s, "state"]]) {
      if (kind === "invalid") writeFileSync(p, Buffer.from([0xff]))
      else if (kind === "duplicate") writeFileSync(p, type === "state" ? '{"x":{},"x":{}}' : '{"ts":"now","event":"ok","event":"bad"}\n')
      else if (kind === "nul") writeFileSync(p, "abc\0def")
      else if (kind === "large") writeFileSync(p, "#".repeat(4 * 1024 * 1024 + 1))
      else if (kind === "directory") mkdirSync(p)
      else if (kind === "foreign") writeFileSync(p, "foreign text\n")
      else if (kind === "fifo") assert.equal(spawnSync("mkfifo", [p]).status, 0)
      else if (kind === "symlink") symlinkSync(outside, p)
      else if (kind === "hardlink") linkSync(outside, p)
      else { writeFileSync(p, type === "state" ? "{}" : '{"ts":"now","event":"loaded"}\n'); chmodSync(p, 0o444) }
    }
    const before = kind === "fifo" || kind === "directory" ? null : readFileSync(s)
    const priorLog = kind === "fifo" || kind === "directory" ? null : readFileSync(a)
    assert.equal(block(s).tripped, false); recordPass(source, { statePath: s }); appendAudit({ event: "loaded" }, a)
    if (before) assert.deepEqual(readFileSync(s), before)
    if (priorLog) assert.deepEqual(readFileSync(a), priorLog)
    assert.equal(readFileSync(outside, "utf8"), "foreign\n")
    const payload = JSON.stringify({ tool_name: "Write", tool_input: { file_path: join(root, "new.ts"), content: "// alpha\n// beta\n" } })
    const gate = spawnSync(process.execPath, [cli, "--pre-tool"], { cwd: root, env: { ...env, STOP_AI_SLOP_STATE: s }, input: payload, encoding: "utf8", timeout: 10000 })
    assert.equal(gate.status, 2, `${kind}: ${gate.stderr}`); assert.match(gate.stderr, /multi-line-comment/)
    if (before) assert.deepEqual(readFileSync(s), before)
    const out = spawnSync(process.execPath, [cli, "--audit"], { cwd: root, env: { ...env, STOP_AI_SLOP_LOG: a }, encoding: "utf8", timeout: 10000 })
    assert.equal(out.error, undefined, `${kind}: ${out.error?.message}`)
    if (kind === "readonly") assert.equal(out.status, 0, out.stderr)
    else assert.equal(out.status, 2, `${kind}: ${out.stdout} ${out.stderr}`)
    if (kind === "symlink") assert.ok(lstatSync(s).isSymbolicLink())
  }
  const rot = mk("rotation"), rotated = join(rot, "audit.jsonl"), line = JSON.stringify({ts:"now", verdict:"passed", filePath:"😀".repeat(50)}) + "\n"
  writeFileSync(rotated, line.repeat(3000)); assert.ok(statSync(rotated).size > 512 * 1024)
  appendAudit({ verdict: "blocked", filePath: "last.ts" }, rotated)
  const entries = readFileSync(rotated, "utf8").trim().split("\n").map(JSON.parse)
  assert.equal(entries.at(-1).filePath, "last.ts"); assert.ok(statSync(rotated).size < 512 * 1024)
  const escape = join(rot, "terminal.jsonl"); writeFileSync(escape, JSON.stringify({ ts:"now", verdict:"\u001b[31mBAD", filePath:"x" + String.fromCodePoint(0x202e) + "y", tool:"__proto__" }) + "\n")
  const output = spawnSync(process.execPath, [cli, "--audit"], { cwd: rot, env: { ...env, STOP_AI_SLOP_LOG: escape }, encoding:"utf8", timeout:10000 })
  assert.equal(output.status, 0, output.stderr); assert.ok(!output.stdout.includes(String.fromCodePoint(0x1b))); assert.ok(!output.stdout.includes(String.fromCodePoint(0x202e)))
  const inject = `
    const fs = require('node:fs'), {syncBuiltinESMExports} = require('node:module');
    const [modulePath, target, mode, kind] = process.argv.slice(1), open = fs.openSync, write = fs.writeFileSync, sync = fs.fsyncSync;
    let tempFd, triggered = false;
    fs.openSync = function(p, ...args) {
      const tmp = typeof p === 'string' && /\\.(?:state|audit)\\..*\\.tmp$/.test(p);
      if (tmp && mode === 'collision') { triggered = true; const fd = open(p, 'wx'); try {write(fd, 'foreign temp')} finally {fs.closeSync(fd)} }
      const fd = open.call(this, p, ...args); if (tmp) tempFd = fd; return fd;
    };
    fs.fsyncSync = function(fd) { if (fd === tempFd && mode === 'change') { triggered = true; write(target, 'concurrent\\n'); } if (fd === tempFd && mode === 'appears') { triggered = true; write(target, 'appeared\\n'); } return sync.call(this, fd) };
    syncBuiltinESMExports(); import(require('node:url').pathToFileURL(modulePath).href).then((m) => {
      if (kind === 'state') m.recordBlock('a.ts', ['multi-line-comment'], {statePath:target,now:1000000}); else m.appendAudit({event:'loaded'}, target);
      if (!triggered) process.exit(2)
    });`
  for (const kind of ["state", "audit"]) for (const mode of ["collision", "change", "appears"]) {
    const root = mk(`inject-${kind}-${mode}`), target = join(root, kind)
    const prior = kind === "state" ? "{}" : '{"ts":"now","event":"loaded"}\n'
    if (mode !== "appears") writeFileSync(target, prior)
    const out = spawnSync(process.execPath, ["-e", inject, kind === "state" ? spinner : audit, target, mode, kind], { cwd:root, env, encoding:"utf8", timeout:15000 })
    assert.equal(out.status, 0, `${kind} ${mode}: ${out.stderr}`)
    assert.equal(readFileSync(target, "utf8"), mode === "change" ? "concurrent\n" : mode === "appears" ? "appeared\n" : prior)
    const temps = readdirSync(root).filter((f) => f.startsWith(`.${kind}.`) && f.endsWith(".tmp"))
    if (mode === "collision") {assert.equal(temps.length, 1); assert.equal(readFileSync(join(root, temps[0]), "utf8"), "foreign temp")} else assert.equal(temps.length, 0)
  }
  console.log("hook state and audit: bounded snapshots, hostile paths, rotation and races passed")
} finally { rmSync(parent, { recursive:true, force:true }) }
