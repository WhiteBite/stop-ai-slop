#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, linkSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const parent = mkdtempSync(join(tmpdir(), "slop-baseline-read-")), cli = resolve("skill/scripts/scan.mjs"), cliModule = resolve("skill/scripts/src/runtime/cli.mjs")
const name = "stop-ai-slop.baseline.txt", source = "const x = 1\n// alpha beta\n// gamma delta\nconst y = 2\n"
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
function run(root, args, input) { return spawnSync(process.execPath, [cli, ...args], { cwd: root, env, encoding: "utf8", input, timeout: 30000 }) }
function project(label) {
  const root = join(parent, label); mkdirSync(root); writeFileSync(join(root, "a.ts"), source)
  for (const args of [["init", "-q"], ["add", "a.ts"], ["-c", "user.email=test@example.invalid", "-c", "user.name=Test", "-c", "commit.gpgsign=false", "commit", "-qm", "init"]]) {
    const out = spawnSync("git", args, { cwd: root, env, encoding: "utf8", timeout: 30000 }); assert.equal(out.status, 0, out.stderr)
  }
  writeFileSync(join(root, "a.ts"), source + "const z = 3\n")
  const add = spawnSync("git", ["add", "a.ts"], { cwd: root, env, encoding: "utf8" }); assert.equal(add.status, 0, add.stderr)
  return root
}
function checkModes(root) {
  const payload = JSON.stringify({ tool_input: { file_path: join(root, "a.ts") } })
  const modes = [["scan"], ["--staged"], ["--diff", "HEAD"], ["--harness"], ["--harness", "--staged"], ["--stdin-path"], ["--fix"]]
  for (const args of modes) {
    const out = run(root, args, args[0] === "--stdin-path" ? payload : undefined)
    assert.equal(out.error, undefined, `${args}: ${out.error?.message}`)
    assert.equal(out.status, 2, `${args}: ${out.stdout} ${out.stderr}`)
    assert.match(out.stderr, /baseline/i, `${args}: ${out.stderr}`)
  }
  const messages = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "slop_scan", arguments: { path: "." } } },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "slop_baseline", arguments: {} } },
    { jsonrpc: "2.0", id: 4, method: "ping" },
  ]
  const out = run(root, ["--mcp"], messages.map(JSON.stringify).join("\n") + "\n")
  assert.equal(out.error, undefined, out.error?.message); assert.equal(out.status, 0, out.stderr)
  const responses = out.stdout.trim().split("\n").map(JSON.parse)
  assert.equal(responses.length, 4)
  for (const id of [2, 3]) { const r = responses.find((v) => v.id === id); assert.equal(r.result.isError, true); assert.match(r.result.content[0].text, /baseline/i) }
  assert.deepEqual(responses.find((v) => v.id === 4).result, {})
}
try {
  const valid = project("valid")
  assert.equal(run(valid, ["--baseline-write"]).status, 0)
  assert.equal(run(valid, ["scan"]).status, 0)
  const path = join(valid, name), contents = readFileSync(path, "utf8")
  writeFileSync(path, "\ufeff" + contents); assert.equal(run(valid, ["scan"]).status, 0)
  rmSync(path); const absent = run(valid, ["scan"]); assert.equal(absent.status, 1)
  const kinds = ["invalid", "nul", "large", "directory", ...(process.platform === "win32" ? [] : ["fifo", "symlink", "hardlink"])]
  for (const kind of kinds) {
    const root = project(`fixture-${kind}`), target = join(root, name), outside = join(root, "outside"), before = readFileSync(join(root, "a.ts"))
    writeFileSync(outside, "outside\n")
    if (kind === "invalid") writeFileSync(target, Buffer.from([0xff]))
    else if (kind === "nul") writeFileSync(target, "fp:foo\0bar\n")
    else if (kind === "large") writeFileSync(target, "#".repeat(4 * 1024 * 1024 + 1))
    else if (kind === "directory") mkdirSync(target)
    else if (kind === "fifo") assert.equal(spawnSync("mkfifo", [target]).status, 0)
    else if (kind === "symlink") symlinkSync(outside, target)
    else linkSync(outside, target)
    checkModes(root)
    assert.deepEqual(readFileSync(join(root, "a.ts")), before)
    assert.equal(readFileSync(outside, "utf8"), "outside\n")
  }
  const boundary = project("boundary"), boundaryFile = join(boundary, name)
  writeFileSync(boundaryFile, "#".repeat(4 * 1024 * 1024)); assert.equal(run(boundary, ["scan"]).status, 1); assert.equal(readFileSync(boundaryFile).length, 4 * 1024 * 1024)
  const injection = `
    const fs = require('node:fs'), {syncBuiltinESMExports} = require('node:module');
    const [modulePath, target, timing] = process.argv.slice(1), open = fs.openSync, read = fs.readSync, rename = fs.renameSync;
    let fd, triggered = false;
    fs.openSync = function(p, ...args) {
      if (p === target && timing === 'open' && !triggered) { triggered = true; rename(target, target + '.saved'); }
      const opened = open.call(this, p, ...args); if (p === target) fd = opened; return opened;
    };
    fs.readSync = function(n, ...args) {
      const count = read.call(this, n, ...args);
      if (n === fd && timing === 'read' && !triggered) { triggered = true; rename(target, target + '.saved'); }
      return count;
    };
    syncBuiltinESMExports();
    import(require('node:url').pathToFileURL(modulePath).href).then(({cmdScan}) => {
      const code = cmdScan(['.']); if (code !== 2 || !triggered) { console.error('expected refusal', code, triggered); process.exit(1); }
    });`
  for (const timing of ["open", "read"]) {
    const root = project(`race-${timing}`), target = join(root, name); writeFileSync(target, "# baseline\n")
    const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: root, env, encoding: "utf8", timeout: 30000 })
    assert.equal(top.status, 0, top.stderr)
    const actualTarget = join(top.stdout.trim(), name)
    const out = spawnSync(process.execPath, ["-e", injection, cliModule, actualTarget, timing], { cwd: root, env, encoding: "utf8", timeout: 30000 })
    assert.equal(out.error, undefined, out.error?.message); assert.equal(out.status, 0, out.stderr); assert.equal(existsSync(target), false); assert.equal(readFileSync(target + ".saved", "utf8"), "# baseline\n")
  }
  console.log("baseline reads: CLI, diff, post-tool, harness and MCP fail closed on unsafe input")
} finally { rmSync(parent, { recursive: true, force: true }) }
