#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { linkSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const native = resolve(process.argv[2] ?? "target/release/stop-ai-slop")
const scanner = resolve("skill/scripts/scan.mjs")
const launcher = resolve("skill/scripts/pre-tool-native.sh")
const root = realpathSync(mkdtempSync(join(tmpdir(), "native-attr-precedence-")))
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", STOP_AI_SLOP_NO_BREAKER: "1", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
function run(command, args, input) {
  const p = spawnSync(command, args, { cwd: root, env, input, encoding: "utf8", timeout: 20000, maxBuffer: 8 * 1024 * 1024 })
  assert.equal(p.error, undefined, p.error?.message); assert.equal(p.signal, null); return p
}
function git(...args) { const p = run("git", args); assert.equal(p.status, 0, p.stderr); return p.stdout }
function scan(engine, args, input) { return engine === "node" ? run(process.execPath, [scanner, ...args], input) : run(native, args.map((x) => x === "--pre-tool" ? "--pre-tool-native" : x), input) }
try {
  git("init", "-q"); git("config", "user.name", "Test"); git("config", "user.email", "test@example.invalid")
  mkdirSync(join(root, "src")); mkdirSync(join(root, "src", "sub"))
  const file = join(root, "src/sub/a.ts"), attr = join(root, ".gitattributes"), nested = join(root, "src/.gitattributes")
  const clean = "const x = 1\n", slop = "// alpha beta\n// gamma delta\nconst x = 1\ntry { f() } catch (e) {}\n"
  writeFileSync(file, clean); git("add", "src/sub/a.ts"); git("commit", "-qm", "base")
  writeFileSync(file, slop); git("add", "src/sub/a.ts")
  const cases = [
    ["*.ts linguist-generated\n", true],
    ["*.ts linguist-generated\nsrc/sub/a.ts -linguist-generated\n", false],
    ["*.ts linguist-generated\nsrc/sub/a.ts !linguist-generated\n", false],
    ["*.ts linguist-generated\nsrc/sub/a.ts linguist-generated=false\n", false],
    ["*.ts -linguist-generated\nsrc/sub/a.ts linguist-generated\n", true],
    ["*.ts linguist-generated -linguist-generated\n", false],
    ["*.ts -linguist-generated linguist-generated\n", true],
    ["!*.ts linguist-generated\n[attr]macro linguist-generated\n", false],
    ["src/ linguist-generated\n", false],
  ]
  for (const [text, generated] of cases) {
    writeFileSync(attr, text)
    const fix = scan("native", ["--fix", "--dry-run", "src/sub/a.ts"])
    assert.equal(fix.status, 0, fix.stderr)
    assert.equal(fix.stdout.includes("-// alpha beta"), !generated, `native fix: ${text}`)
    for (const engine of ["node", "native"]) {
      for (const args of [["scan", "src/sub/a.ts"], ["--staged"], ["--diff", "HEAD"]]) {
        const out = scan(engine, args)
        assert.equal(out.status, generated ? 0 : 1, `${engine} ${args}: ${text}\n${out.stdout}\n${out.stderr}`)
      }
      for (const args of [["--integrity", "src/sub/a.ts"], ["--integrity", "--staged"], ["--integrity", "--diff", "HEAD"]]) {
        const out = scan(engine, args)
        assert.equal(out.status, generated ? 0 : 1, `${engine} integrity ${args}: ${text} ${out.stderr}`)
      }
      writeFileSync(file, clean)
      const payload = JSON.stringify({ tool_name: "Write", tool_input: { file_path: file, content: slop } })
      const hook = scan(engine, ["--pre-tool"], payload)
      assert.equal(hook.status, engine === "native" && process.platform === "win32" ? 75 : generated ? 0 : 2, `${engine} hook: ${text} ${hook.stderr}`)
      if (engine === "node" && text === "*.ts linguist-generated\n") {
        const newFile = join(root, "src/sub/new.ts")
        const newHook = scan(engine, ["--pre-tool"], JSON.stringify({ tool_name: "Write", tool_input: { file_path: newFile, content: slop } }))
        assert.equal(newHook.status, 0, `new generated file: ${newHook.stderr}`)
      }
      writeFileSync(file, slop)
    }
  }
  writeFileSync(attr, "*.ts linguist-generated\n")
  for (const data of ["*.ts -linguist-generated\n", "*.ts linguist-generated\n", "*.ts other=value\n"]) {
    writeFileSync(nested, data)
    const fixed = scan("native", ["--fix", "--dry-run", "src/sub/a.ts"])
    assert.ok(fixed.stdout.includes("-// alpha beta"), fixed.stdout)
    for (const engine of ["node", "native"]) {
      for (const args of [["scan", "src/sub/a.ts"], ["--staged"], ["--diff", "HEAD"], ["--integrity", "src/sub/a.ts"], ["--integrity", "--staged"], ["--integrity", "--diff", "HEAD"]]) assert.equal(scan(engine, args).status, 1, `${engine} nested ${args}`)
      writeFileSync(file, clean)
      const hook = scan(engine, ["--pre-tool"], JSON.stringify({ tool_name: "Write", tool_input: { file_path: file, content: slop } }))
      assert.equal(hook.status, engine === "native" && process.platform === "win32" ? 75 : 2, `${engine} nested hook`)
      writeFileSync(file, slop)
    }
    rmSync(nested)
  }
  writeFileSync(file, clean)
  const hookPayload = JSON.stringify({ tool_name: "Write", tool_input: { file_path: file, content: clean } })
  const unsafeScan = (gitDiff = false) => {
    const before = readFileSync(file, "utf8")
    for (const engine of ["node", "native"]) {
      for (const args of [["scan", "src/sub/a.ts"], ["--integrity", "src/sub/a.ts"], ["--arch", "src/sub/a.ts"], ["--drift", "src/sub/a.ts"], ["--clones", "src/sub/a.ts"], ["--harness", "src/sub/a.ts"], ["--fix", "--dry-run", "src/sub/a.ts"], ["--fix", "src/sub/a.ts"]]) {
        const out = scan(engine, args)
        assert.equal(out.status, 2, `${engine} ${args}: ${out.stdout} ${out.stderr}`)
        assert.equal(readFileSync(file, "utf8"), before, `${engine} must not modify source`)
      }
      if (gitDiff) for (const args of [["--staged"], ["--diff", "HEAD"], ["--integrity", "--staged"], ["--integrity", "--diff", "HEAD"]]) {
        const out = scan(engine, args)
        assert.equal(out.status, 2, `${engine} ${args}: ${out.stdout} ${out.stderr}`)
      }
      const messages = [
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "slop_scan", arguments: { path: "src/sub/a.ts" } } },
        { jsonrpc: "2.0", id: 3, method: "ping" },
      ]
      const out = scan(engine, ["--mcp"], messages.map(JSON.stringify).join("\n") + "\n")
      assert.equal(out.status, 0, out.stderr)
      const responses = out.stdout.trim().split("\n").map(JSON.parse)
      assert.equal(responses[1].result.isError, true, `${engine} MCP should surface unsafe metadata`)
      assert.deepEqual(responses[2].result, {})
    }
  }
  const unsafeHook = () => {
    const result = scan("native", ["--pre-tool"], hookPayload)
    assert.equal(result.status, 75, `unsafe nested metadata must delegate: ${result.stderr}`)
    assert.equal(result.stdout, ""); assert.equal(result.stderr, "")
    assert.equal(scan("node", ["--pre-tool"], hookPayload).status, 2)
    if (process.platform !== "win32") {
      env.STOP_AI_SLOP_NATIVE_BIN = native
      assert.equal(run("sh", [launcher], hookPayload).status, 2)
      delete env.STOP_AI_SLOP_NATIVE_BIN
    }
  }
  for (const data of [Buffer.from([0xff]), "bad\0value", Buffer.alloc(4 * 1024 * 1024 + 1, 97)]) {
    writeFileSync(nested, data); writeFileSync(file, slop); unsafeScan(true); writeFileSync(file, clean); unsafeHook(); rmSync(nested)
  }
  // A later unsafe candidate must not allow an earlier planned fix to be written.
  const first = join(root, "first.ts")
  writeFileSync(attr, "*.ts linguist-generated\nfirst.ts -linguist-generated\n")
  writeFileSync(first, slop); writeFileSync(file, slop); writeFileSync(nested, "bad\0value")
  for (const engine of ["node", "native"]) {
    const fix = scan(engine, ["--fix", "first.ts", "src/sub/a.ts"])
    assert.equal(fix.status, 2, `${engine}: later metadata failure must abort fixes`)
    assert.equal(readFileSync(first, "utf8"), slop); assert.equal(readFileSync(file, "utf8"), slop)
  }
  rmSync(first); rmSync(nested); writeFileSync(attr, "*.ts linguist-generated\n")
  if (process.platform !== "win32") {
    const other = join(root, "other-attributes"); writeFileSync(other, "*.ts text\n")
    symlinkSync(other, nested)
    writeFileSync(file, slop); unsafeScan(); writeFileSync(file, clean); unsafeHook(); writeFileSync(file, slop)
    rmSync(nested)
    linkSync(other, nested); writeFileSync(file, slop); unsafeScan(); writeFileSync(file, clean); unsafeHook(); writeFileSync(file, slop); rmSync(nested)
    const fifo = run("mkfifo", [nested]); assert.equal(fifo.status, 0, fifo.stderr)
    writeFileSync(file, slop); unsafeScan(); writeFileSync(file, clean); unsafeHook(); writeFileSync(file, slop)
    rmSync(nested)
  }
  console.log("native generated attributes: root precedence and conservative nested handling across scan, diff, staged and hook passed")
} finally { rmSync(root, { recursive: true, force: true }) }
