#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, linkSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { evaluateEdit } from "../../skill/scripts/src/gate/gate.mjs"
import { loadGitattributesGenerated, gitattrGlobMatch } from "../../skill/scripts/src/generated.mjs"

const parent = mkdtempSync(join(tmpdir(), "slop-generated-sec-")), cli = resolve("skill/scripts/scan.mjs"), modulePath = resolve("skill/scripts/src/generated.mjs")
const name = ".gitattributes", source = "const x = 1\n// alpha beta\n// gamma delta\nconst y = 2\n", baseline = "# baseline\nold.ts:2\n"
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
function run(root, args, input) { return spawnSync(process.execPath, [cli, ...args], { cwd: root, env, input, encoding: "utf8", timeout: 30000 }) }
function project(label) {
  const root = join(parent, label); mkdirSync(root); writeFileSync(join(root, "a.ts"), source); writeFileSync(join(root, "stop-ai-slop.baseline.txt"), baseline)
  for (const args of [["init", "-q"], ["add", "a.ts"], ["-c", "user.email=test@example.invalid", "-c", "user.name=Test", "-c", "commit.gpgsign=false", "commit", "-qm", "init"]]) {
    const out = spawnSync("git", args, { cwd: root, env, encoding: "utf8", timeout: 30000 }); assert.equal(out.status, 0, out.stderr)
  }
  writeFileSync(join(root, "a.ts"), source + "const z = 3\n")
  const add = spawnSync("git", ["add", "a.ts"], { cwd: root, env, encoding: "utf8" }); assert.equal(add.status, 0, add.stderr)
  return root
}
function checkModes(root) {
  const payloads = {
    "--stdin-path": JSON.stringify({ tool_input: { file_path: join(root, "a.ts") } }),
    "--pre-tool": JSON.stringify({ tool_name: "Write", tool_input: { file_path: join(root, "a.ts"), content: "const x = 1\n" } }),
    patch: JSON.stringify({ tool_name: "apply_patch", tool_input: { patch: "*** Begin Patch\n*** Update File: a.ts\n+const x = 1\n*** End Patch\n" } }),
  }
  const modes = [["scan"], ["--staged"], ["--diff", "HEAD"], ["--harness"], ["--harness", "--staged"], ["--stdin-path"], ["--pre-tool"], ["--pre-tool", "patch"], ["--fix"], ["--fix", "--dry-run"], ["--baseline-write"], ["--baseline-prune"]]
  for (const args of modes) {
    const key = args[1] === "patch" ? "patch" : args[0], actualArgs = args.filter((arg) => arg !== "patch")
    const out = run(root, actualArgs, payloads[key])
    assert.equal(out.error, undefined, `${args}: ${out.error?.message}`); assert.equal(out.status, 2, `${args}: ${out.stdout} ${out.stderr}`)
    assert.match(out.stderr, /gitattributes/i, `${args}: ${out.stderr}`)
  }
  const messages = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "slop_scan", arguments: { path: "." } } },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "slop_harness", arguments: { path: "." } } },
    { jsonrpc: "2.0", id: 4, method: "ping" },
  ]
  const out = run(root, ["--mcp"], messages.map(JSON.stringify).join("\n") + "\n")
  assert.equal(out.error, undefined, out.error?.message); assert.equal(out.status, 0, out.stderr)
  const responses = out.stdout.trim().split("\n").map(JSON.parse)
  for (const id of [2, 3]) assert.equal(responses.find((r) => r.id === id).result.isError, true)
  assert.deepEqual(responses.find((r) => r.id === 4).result, {})
  assert.throws(() => evaluateEdit("write", { filePath: join(root, "new.ts"), content: "const x = 1\n" }, { root, disableBreaker: true }), /gitattributes|UTF-8|symlink|single-link|ENOENT|NUL|exceeds|directory/i)
  assert.equal(readFileSync(join(root, "stop-ai-slop.baseline.txt"), "utf8"), baseline)
}
try {
  const valid = project("valid"), config = join(valid, name), args = { filePath: join(valid, "new.ts"), content: "// first\n// second\n" }
  assert.equal(loadGitattributesGenerated(valid), null)
  writeFileSync(config, "\ufeff*.ts linguist-generated\n")
  assert.equal(evaluateEdit("write", args, { root: valid, disableBreaker: true }).blocked, false)
  writeFileSync(config, "*.js linguist-generated\n")
  assert.equal(evaluateEdit("write", args, { root: valid, disableBreaker: true }).blocked, true)
  writeFileSync(config, Buffer.from([0xff])); assert.throws(() => evaluateEdit("write", args, { root: valid, disableBreaker: true }), /UTF-8/)
  const globCases = [
    ["*.ts", "x.ts", true], ["*.ts", "dir/x.ts", true], ["*.ts", "dir/x.ts.bak", false],
    ["/root/*.ts", "root/a.ts", true], ["/root/*.ts", "dir/root/a.ts", false],
    ["b.ts", "a/b.ts", true], ["b.ts", "ab.ts", false],
    ["src/**", "src/", true], ["src/**", "src/a/b.ts", true], ["src/**", "srcx/a.ts", false], ["src/**", "src", false],
    ["src/**/a?.rs", "src/deep/ab.rs", true], ["src/**/a?.rs", "src/a1.rs", false],
    ["**/a", "a/b/a", true], ["**/a", "x/a", true], ["**/a", "a", false],
    ["a*b?c", "abbbc", true], ["a*b?c", "a/xb?c", false],
    ["a*b", "a/xb", false], ["a**b", "a/x/yb", true], ["a**b", "ab", true],
    ["[abc].ts", "[abc].ts", true], ["[abc].ts", "a.ts", false],
    ["a.b+*.ts", "a.b+file.ts", true], ["a.b+*.ts", "aXbYfile.ts", false],
    ["foo?.ts", "foo1.ts", true], ["foo?.ts", "foo/.ts", false], ["?", "/", false],
    ["gen/", "gen/", true], ["gen/", "gen/x", false],
    ["**", "a/b", true], ["**", "a\nb", false], ["**", "a\rb", false], ["**", "a\u2028b", false],
    ["a?b", "a\nb", true], ["a*b", "a\nb", true],
    ["😀?.ts", "😀x.ts", true], ["😀?.ts", "😀.ts", false],
    ["", "", true], ["", "gen/", true], ["", "gen/x", false], ["", "a/b", false],
    ["***", "a/b/c", true], ["a***b", "a/x/yb", true],
    ["x**", "x/y/z", true], ["**a", "x/y/a", true],
  ]
  for (const [pattern, path, expected] of globCases) assert.equal(gitattrGlobMatch(pattern, path), expected, `${pattern} ${JSON.stringify(path)}`)
  writeFileSync(config, "x".repeat(513) + " linguist-generated\n"); assert.throws(() => loadGitattributesGenerated(valid), /limits/)
  writeFileSync(config, "*.js linguist-generated\n".repeat(1025)); assert.throws(() => loadGitattributesGenerated(valid), /limits/)
  const kinds = ["invalid", "nul", "large", "directory", ...(process.platform === "win32" ? [] : ["fifo", "symlink", "hardlink"])]
  for (const kind of kinds) {
    const root = project(`fixture-${kind}`), target = join(root, name), outside = join(root, "outside"), before = readFileSync(join(root, "a.ts"))
    writeFileSync(outside, "outside\n")
    if (kind === "invalid") writeFileSync(target, Buffer.from([0xff]))
    else if (kind === "nul") writeFileSync(target, "rules:\n\0")
    else if (kind === "large") writeFileSync(target, "#".repeat(4 * 1024 * 1024 + 1))
    else if (kind === "directory") mkdirSync(target)
    else if (kind === "fifo") assert.equal(spawnSync("mkfifo", [target]).status, 0)
    else if (kind === "symlink") symlinkSync(outside, target)
    else linkSync(outside, target)
    checkModes(root); assert.deepEqual(readFileSync(join(root, "a.ts")), before); assert.equal(readFileSync(outside, "utf8"), "outside\n")
  }
  const boundary = project("boundary"), boundaryFile = join(boundary, name)
  writeFileSync(boundaryFile, "#".repeat(4 * 1024 * 1024)); assert.equal(loadGitattributesGenerated(boundary), null); assert.equal(run(boundary, ["scan"]).status, 1)
  const injection = `
    const fs = require('node:fs'), {syncBuiltinESMExports} = require('node:module');
    const [modulePath, target, timing, root] = process.argv.slice(1), open = fs.openSync, read = fs.readSync, rename = fs.renameSync;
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
    import(require('node:url').pathToFileURL(modulePath).href).then(({loadGitattributesGenerated}) => {
      try { loadGitattributesGenerated(root); console.error('expected refusal'); process.exit(1); }
      catch { if (!triggered) { console.error('not triggered'); process.exit(1); } }
    });`
  for (const timing of ["open", "read"]) {
    const root = project(`race-${timing}`), target = join(root, name); writeFileSync(target, "rules: {}\n")
    const out = spawnSync(process.execPath, ["-e", injection, modulePath, target, timing, root], { cwd: root, env, encoding: "utf8", timeout: 30000 })
    assert.equal(out.error, undefined, out.error?.message); assert.equal(out.status, 0, out.stderr); assert.equal(existsSync(target), false); assert.equal(readFileSync(target + ".saved", "utf8"), "rules: {}\n")
  }
  console.log("generated metadata: bounded stable reads and fail-closed CLI/hooks/MCP passed")
} finally { rmSync(parent, { recursive: true, force: true }) }
