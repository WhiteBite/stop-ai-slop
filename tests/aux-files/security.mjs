#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"

const parent = mkdtempSync(join(tmpdir(), "slop-aux-sec-")), cli = resolve("skill/scripts/scan.mjs")
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
const project = (name) => { const dir = join(parent, name); mkdirSync(dir); writeFileSync(join(dir, "a.ts"), "const x = 1\n"); return dir }
const run = (cwd, args, input) => spawnSync(process.execPath, [cli, ...args], { cwd, env, input, encoding: "utf8", timeout: 20000 })
try {
  const valid = project("valid"), target = join(valid, "input")
  writeFileSync(target, "\ufeff[]\n"); assert.equal(run(valid, ["--arch", "--layers", target]).status, 0)
  writeFileSync(target, "[" + " ".repeat(4 * 1024 * 1024 - 2) + "]")
  assert.equal(run(valid, ["--arch", "--layers", target]).status, 0)
  writeFileSync(target, "hello\n")
  for (const args of [["--stop-check", "--no-receipt-required", "--input", target], ["--prose", "--pr-body", "--input", target]]) assert.equal(run(valid, args).status, 0, args)
  writeFileSync(target, JSON.stringify({ tool_name: "Bash", tool_input: { command: "git push --force" } }) + "\n")
  const stop = run(valid, ["--stop-check", "--no-receipt-required"], JSON.stringify({ transcript_path: target }))
  assert.equal(stop.status, 1, stop.stderr); assert.match(stop.stdout, /shell-tamper/)
  const kinds = ["invalid", "nul", "large", "directory", "missing", ...(process.platform === "win32" ? [] : ["fifo", "symlink", "hardlink", "readonly"])]
  for (const kind of kinds) {
    const root = project(`fixture-${kind}`), file = join(root, "payload"), outside = join(root, "outside"); writeFileSync(outside, "outside\n")
    if (kind === "invalid") writeFileSync(file, Buffer.from([0xff]))
    else if (kind === "nul") writeFileSync(file, "hello\0world")
    else if (kind === "large") writeFileSync(file, "x".repeat(4 * 1024 * 1024 + 1))
    else if (kind === "directory") mkdirSync(file)
    else if (kind === "fifo") assert.equal(spawnSync("mkfifo", [file]).status, 0)
    else if (kind === "symlink") symlinkSync(outside, file)
    else if (kind === "hardlink") linkSync(outside, file)
    else if (kind === "readonly") { writeFileSync(file, "[]\n"); chmodSync(file, 0o444) }
    if (kind !== "readonly") {
      const commands = [["--arch", "--layers", file], ["--stop-check", "--no-receipt-required", "--input", file], ["--prose", "--pr-body", "--input", file]]
      for (const args of commands) { const out = run(root, args); assert.equal(out.error, undefined, `${kind} ${args}: ${out.error?.message}`); assert.equal(out.status, 2, `${kind} ${args}: ${out.stdout} ${out.stderr}`) }
      const transcript = run(root, ["--stop-check", "--no-receipt-required"], JSON.stringify({ transcript_path: file }))
      assert.equal(transcript.status, 2, `${kind}: ${transcript.stderr}`)
    }
    assert.equal(readFileSync(outside, "utf8"), "outside\n")
  }
  const transcriptModule = resolve("skill/scripts/src/integrity/stop-check.mjs")
  const race = `
    const fs = require('node:fs'), {syncBuiltinESMExports} = require('node:module');
    const [modulePath, target, timing, root] = process.argv.slice(1), open = fs.openSync, read = fs.readSync, rename = fs.renameSync;
    let fd, triggered = false;
    fs.openSync = function(p, ...args) {
      if (p === target && timing === 'open' && !triggered) { triggered = true; rename(target, target + '.saved'); }
      const n = open.call(this, p, ...args); if (p === target) fd = n; return n;
    };
    fs.readSync = function(n, ...args) { const count = read.call(this, n, ...args); if (n === fd && timing === 'read' && !triggered) { triggered = true; rename(target, target + '.saved'); } return count; };
    syncBuiltinESMExports(); import(require('node:url').pathToFileURL(modulePath).href).then(({evaluateStopCheck}) => {
      try { evaluateStopCheck(JSON.stringify({transcript_path: target}), root, {requireReceipt:false}); process.exit(1) } catch { if (!triggered) process.exit(2) }
    });`
  for (const timing of ["open", "read"]) {
    const root = project(`transcript-race-${timing}`), file = join(root, "transcript.jsonl"), text = '{"command":"git push --force"}\n'
    writeFileSync(file, text)
    const out = spawnSync(process.execPath, ["-e", race, transcriptModule, file, timing, root], { cwd: root, env, encoding: "utf8", timeout: 20000 })
    assert.equal(out.status, 0, `${timing}: ${out.stderr}`); assert.equal(existsSync(file), false); assert.equal(readFileSync(file + ".saved", "utf8"), text)
  }
  console.log("auxiliary inputs: bounded reads and transcript race failures passed")
} finally { rmSync(parent, { recursive: true, force: true }) }
