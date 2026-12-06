#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"
import { collectMatchingFiles } from "../../skill/scripts/src/runtime/paths.mjs"
import { collectFiles, gitListedFiles } from "../../skill/scripts/src/runtime/git.mjs"

const root = mkdtempSync(join(tmpdir(), "slop-walk-sec-")), cli = resolve("skill/scripts/scan.mjs"), pathsModule = resolve("skill/scripts/src/runtime/paths.mjs")
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
const run = (cwd, args, input) => spawnSync(process.execPath, [cli, ...args], { cwd, env, input, encoding: "utf8", timeout: 20000 })
try {
  const normal = join(root, "normal"); mkdirSync(normal); mkdirSync(join(normal, "nested")); mkdirSync(join(normal, "skip"))
  writeFileSync(join(normal, "nested", "a.ts"), "const a = 1\n"); writeFileSync(join(normal, "nested", "a.md"), "hello\n"); writeFileSync(join(normal, "skip", "b.ts"), "const b = 1\n")
  assert.deepEqual(collectFiles([".", "nested"], normal, ["skip"]), [join(normal, "nested", "a.md"), join(normal, "nested", "a.ts")])
  assert.deepEqual(collectMatchingFiles([".", "nested"], normal, (p) => p.endsWith(".md"), ["skip"]), [join(normal, "nested", "a.md")])
  assert.throws(() => collectMatchingFiles(["missing"], normal, () => true), /ENOENT/)
  if (process.platform !== "win32") {
    symlinkSync(join(normal, "nested"), join(normal, "link"))
    assert.throws(() => collectFiles(["link"], normal), /symlink/)
    assert.throws(() => collectMatchingFiles(["link"], normal, () => true), /symlink/)
  }
  const deep = join(root, "deep"); mkdirSync(deep); let dir = deep
  for (let i = 0; i < 65; i++) { dir = join(dir, "d"); mkdirSync(dir) }
  writeFileSync(join(dir, "a.ts"), "const a = 1\n"); writeFileSync(join(deep, "stop-ai-slop.baseline.txt"), "unchanged\n")
  for (const args of [["scan"], ["--fix"], ["--baseline-write"], ["--harness"], ["--ui"], ["--prose"]]) {
    const out = run(deep, args); assert.equal(out.error, undefined, out.error?.message); assert.equal(out.status, 2, `${args}: ${out.stdout} ${out.stderr}`); assert.match(out.stderr, /depth 64/)
  }
  assert.equal(readFileSync(join(deep, "stop-ai-slop.baseline.txt"), "utf8"), "unchanged\n")
  const requests = [{jsonrpc:"2.0",id:99,method:"initialize",params:{protocolVersion:"2025-11-25"}},{jsonrpc:"2.0",method:"notifications/initialized"},{ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "slop_scan", arguments: { path: "." } } }, { jsonrpc: "2.0", id: 2, method: "ping" }]
  const response = run(deep, ["--mcp"], requests.map(JSON.stringify).join("\n") + "\n")
  assert.equal(response.status, 0, response.stderr); const replies = response.stdout.trim().split("\n").map(JSON.parse)
  assert.equal(replies.find((r) => r.id === 1).result.isError, true); assert.deepEqual(replies.find((r) => r.id === 2).result, {})
  const script = `
    const fs = require('node:fs'), {syncBuiltinESMExports} = require('node:module');
    const [modulePath, root, mode] = process.argv.slice(1); let reads = 0, closed = false;
    const original = fs.opendirSync;
    fs.opendirSync = function(path, ...args) {
      if (path !== root) return original.call(this, path, ...args);
      if (mode === 'open') throw Object.assign(new Error('denied'), {code: 'EACCES'});
      return {readSync() { if (mode === 'read') throw new Error('injected read'); return {name: 'f' + (++reads) + '.ts', isDirectory() {return false}} }, closeSync() {closed = true}};
    };
    syncBuiltinESMExports();
    import(require('node:url').pathToFileURL(modulePath).href).then(({walkMatchingFiles}) => {
      try { walkMatchingFiles([root], root, () => mode === 'selected'); console.error('no refusal'); process.exit(1); }
      catch (error) { if ((mode !== 'open' && !closed) || !/denied|injected read|100000|10000/.test(error.message)) { console.error(error); process.exit(1); } }
    });`
  for (const mode of ["open", "read", "selected", "entries"]) {
    const out = spawnSync(process.execPath, ["-e", script, pathsModule, normal, mode], { env, encoding: "utf8", timeout: 20000 })
    assert.equal(out.error, undefined, `${mode}: ${out.error?.message}`); assert.equal(out.status, 0, `${mode}: ${out.stderr}`)
  }
  if (process.platform !== "win32") {
    const bin = join(root, "fake-bin"); mkdirSync(bin); const fake = join(bin, "git")
    const modulePath = resolve("skill/scripts/src/runtime/git.mjs")
    const check = `import {gitListedFiles} from ${JSON.stringify(new URL(`file://${modulePath}`).href)}; try {gitListedFiles(process.cwd()); process.exit(1)} catch(e) {console.error(e.message)}`
    for (const [kind, body] of [["invalid", "printf '\\377\\0'"], ["unsafe", "printf '../evil.ts\\0'"], ["incomplete", "printf 'file.ts'"], ["count", "i=0; while [ $i -le 100000 ]; do printf 'f%s.ts\\0' $i; i=$((i + 1)); done"]]) {
      writeFileSync(fake, `#!/bin/sh\n${body}\n`); chmodSync(fake, 0o755)
      const out = spawnSync(process.execPath, ["--input-type=module", "-e", check], { cwd: normal, env: { ...env, PATH: bin + ":" + env.PATH }, encoding: "utf8", timeout: 20000 })
      assert.equal(out.status, 0, `${kind}: ${out.stderr}`); assert.match(out.stderr, /ls-files/)
    }
  }
  assert.equal(gitListedFiles(normal), null)
  const repo = join(root, "repo"); mkdirSync(repo)
  assert.equal(spawnSync("git", ["init", "-q"], {cwd: repo, env}).status, 0)
  const bom = "\ufeffbom.ts"; writeFileSync(join(repo, bom), "const x = 1\n")
  assert.equal(spawnSync("git", ["add", "--", bom], {cwd: repo, env}).status, 0)
  assert.ok(gitListedFiles(repo).includes(bom))
  assert.throws(() => collectMatchingFiles(Array(10001).fill("."), normal, () => true), /10000 paths/)
  console.log("traversal: bounded selection, depth, entry limits, Git paths and injected failures passed")
} finally { rmSync(root, { recursive: true, force: true }) }
