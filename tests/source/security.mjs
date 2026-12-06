#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"
import { readDisk, readScannable } from "../../skill/scripts/src/runtime/diskio.mjs"
import { collectFiles, scanFiles } from "../../skill/scripts/src/runtime/git.mjs"

const parent = mkdtempSync(join(tmpdir(), "slop-source-sec-")), cli = resolve("skill/scripts/scan.mjs"), diskModule = resolve("skill/scripts/src/runtime/diskio.mjs")
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
function git(root, ...args) { const p = spawnSync("git", args, { cwd: root, env, encoding: "utf8", timeout: 30000 }); assert.equal(p.status, 0, p.stderr) }
function project(name) {
  const root = join(parent, name); mkdirSync(root); git(root, "init", "-q"); writeFileSync(join(root, "a.ts"), "const x = 1\n")
  git(root, "add", "a.ts"); git(root, "-c", "user.email=test@example.invalid", "-c", "user.name=Test", "-c", "commit.gpgsign=false", "commit", "-qm", "init")
  writeFileSync(join(root, "a.ts"), "// first\n// second\nconst x = 1\n"); git(root, "add", "a.ts")
  return root
}
function run(root, args, input) { return spawnSync(process.execPath, [cli, ...args], { cwd: root, env, input, encoding: "utf8", timeout: 20000 }) }
function verify(root) {
  const file = join(root, "a.ts"), saved = "# baseline\nold.ts:2\n"; writeFileSync(join(root, "stop-ai-slop.baseline.txt"), saved)
  const payload = JSON.stringify({ tool_name: "Write", tool_input: { file_path: file, content: "const x = 2\n" } })
  for (const [args, input] of [[["scan"], null], [["scan", "--cache"], null], [["scan", "a.ts"], null], [["--harness"], null], [["--staged"], null], [["--harness", "--staged"], null], [["--fix"], null], [["--baseline-write"], null], [["--baseline-prune"], null], [["--stdin-path"], payload], [["--pre-tool"], payload]]) {
    const out = run(root, args, input); assert.equal(out.error, undefined, `${args}: ${out.error?.message}`); assert.equal(out.status, 2, `${args}: ${out.stdout} ${out.stderr}`)
  }
  assert.equal(readFileSync(join(root, "stop-ai-slop.baseline.txt"), "utf8"), saved)
  const messages = [{jsonrpc:"2.0",id:99,method:"initialize",params:{protocolVersion:"2025-11-25"}},{jsonrpc:"2.0",method:"notifications/initialized"},{jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"slop_scan",arguments:{path:"."}}},{jsonrpc:"2.0",id:2,method:"ping"}]
  const out = run(root, ["--mcp"], messages.map(JSON.stringify).join("\n") + "\n")
  assert.equal(out.status, 0, out.stderr); const replies = out.stdout.trim().split("\n").map(JSON.parse)
  assert.equal(replies.find((r) => r.id === 1).result.isError, true); assert.deepEqual(replies.find((r) => r.id === 2).result, {})
}
try {
  const valid = project("valid"), file = join(valid, "a.ts")
  writeFileSync(file, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("const x = 1\n", "utf16le")]))
  assert.equal(readScannable(file), "const x = 1\n"); assert.equal(readDisk(file), "const x = 1\n")
  writeFileSync(file, Buffer.from([0x61, 0, 0x62])); assert.equal(readScannable(file), null)
  writeFileSync(file, Buffer.from([0xff, 0x61])); assert.equal(readScannable(file), "\ufffda")
  writeFileSync(file, Buffer.alloc(4 * 1024 * 1024)); assert.equal(readScannable(file), null)
  assert.throws(() => scanFiles(Array(10001).fill(file), valid), /10000/)
  assert.throws(() => scanFiles(Array(65).fill(file), valid), /256 MiB/)
  rmSync(file); assert.equal(readDisk(file), null); assert.deepEqual(collectFiles(["."], valid), [])
  const kinds = ["large", "directory", ...(process.platform === "win32" ? [] : ["fifo", "symlink", "hardlink"])]
  for (const kind of kinds) {
    const root = project(kind), target = join(root, "a.ts"), outside = join(root, "foreign.txt"); writeFileSync(outside, "untouched\n"); rmSync(target)
    if (kind === "large") writeFileSync(target, Buffer.alloc(4 * 1024 * 1024 + 1))
    else if (kind === "directory") mkdirSync(target)
    else if (kind === "fifo") assert.equal(spawnSync("mkfifo", [target]).status, 0)
    else if (kind === "symlink") symlinkSync(outside, target)
    else linkSync(outside, target)
    verify(root); assert.equal(readFileSync(outside, "utf8"), "untouched\n")
  }
  const inject = `
    const fs = require('node:fs'), {syncBuiltinESMExports} = require('node:module');
    const [modulePath, target, timing] = process.argv.slice(1), open = fs.openSync, read = fs.readSync, rename = fs.renameSync;
    let fd, triggered = false;
    fs.openSync = function(p, ...args) {
      if (p === target && timing === 'open' && !triggered) { triggered = true; rename(target, target + '.saved'); }
      const n = open.call(this, p, ...args); if (p === target) fd = n; return n;
    };
    fs.readSync = function(n, ...args) { const count = read.call(this, n, ...args); if (n === fd && timing === 'read' && !triggered) { triggered = true; rename(target, target + '.saved'); } return count; };
    syncBuiltinESMExports(); import(require('node:url').pathToFileURL(modulePath).href).then(({readScannable}) => {
      try { readScannable(target); process.exit(1) } catch { if (!triggered) process.exit(2) }
    });`
  for (const timing of ["open", "read"]) {
    const root = project(`race-${timing}`), target = join(root, "a.ts")
    const out = spawnSync(process.execPath, ["-e", inject, diskModule, target, timing], { cwd: root, env, encoding: "utf8", timeout: 30000 })
    assert.equal(out.status, 0, out.stderr); assert.equal(existsSync(target), false); assert.equal(readFileSync(target + ".saved", "utf8"), "// first\n// second\nconst x = 1\n")
  }
  console.log("source: bounded reads, encodings, selection, races and CLI/hooks/MCP failures passed")
} finally { rmSync(parent, { recursive: true, force: true }) }
