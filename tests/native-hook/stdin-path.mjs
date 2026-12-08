#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
const root = fileURLToPath(new URL("../..", import.meta.url)), native = resolve(process.argv[2] ?? "target/debug/stop-ai-slop")
const scanner = join(root, "skill/scripts/scan.mjs"), dir = mkdtempSync(join(tmpdir(), "slop-stdin-path-"))
const env = { ...process.env, STOP_AI_SLOP_LANG: "en" }
function run(cmd, args, input, cwd = dir) {
  const out = spawnSync(cmd, args, { cwd, input, env, encoding: "utf8", timeout: 15000 })
  assert.equal(out.error, undefined, out.error?.message); assert.equal(out.signal, null)
  return { status: out.status, stdout: out.stdout, stderr: out.stderr }
}
try {
  writeFileSync(join(dir, "bad.ts"), "const x = 1\n// alpha beta\n// gamma delta\nconst y = 2\n")
  writeFileSync(join(dir, "clean.ts"), "const x = 1\n")
  writeFileSync(join(dir, "unknown.bin"), "abcdef")
  mkdirSync(join(dir, "dir.ts"))
  const inputs = [JSON.stringify({ tool_input: { file_path: "bad.ts" } }), JSON.stringify({ tool_input: { filePath: "bad.ts" } }), JSON.stringify({ tool_input: { file_path: null, filePath: "bad.ts" } }), JSON.stringify({ tool_input: { file_path: "clean.ts" } }), JSON.stringify({ tool_input: { file_path: "missing.ts" } }), JSON.stringify({ tool_input: { file_path: "unknown.bin" } }), JSON.stringify({ tool_input: { file_path: "" } }), JSON.stringify({ tool_input: { file_path: 3 } }), "{}"]
  for (const input of inputs) assert.deepEqual(run(native, ["--stdin-path"], input), run(process.execPath, [scanner, "--stdin-path"], input), input)
  const bad = run(native, ["--stdin-path"], inputs[0]); assert.equal(bad.status, 2); assert.equal(bad.stdout, ""); assert.match(bad.stderr, /multi-line-comment/)
  const malformed = run(native, ["--stdin-path"], "{oops"); assert.equal(malformed.status, 2); assert.match(malformed.stderr, /invalid hook payload/)
  const directory = run(native, ["--stdin-path"], JSON.stringify({ tool_input: { file_path: "dir.ts" } })); assert.equal(directory.status, 2)
  const combined = run(native, ["--stdin-path", "--harness"], inputs[0]); assert.equal(combined.status, 2)
  // SEC-F5: a fingerprint baselined under one rel must not mask the same text in another file.
  const scoped = mkdtempSync(join(tmpdir(), "slop-stdin-scope-"))
  try {
    const body = "const x = 1\n// alpha beta\n// gamma delta\nconst y = 2\n"
    writeFileSync(join(scoped, "a.ts"), body)
    const write = run(process.execPath, [scanner, "--baseline-write"], "", scoped)
    assert.equal(write.status, 0, write.stderr)
    writeFileSync(join(scoped, "b.ts"), body)
    const payload = (name) => JSON.stringify({ tool_input: { file_path: name } })
    for (const name of ["a.ts", "b.ts"]) {
      assert.deepEqual(run(native, ["--stdin-path"], payload(name), scoped), run(process.execPath, [scanner, "--stdin-path"], payload(name), scoped), name)
    }
    assert.equal(run(native, ["--stdin-path"], payload("b.ts"), scoped).status, 2)
    assert.equal(run(native, ["--stdin-path"], payload("a.ts"), scoped).status, 0)
  } finally { rmSync(scoped, { recursive: true, force: true }) }
  writeFileSync(join(dir, ".stop-ai-slop.yaml"), "rules:\n  multi-line-comment: off\n")
  assert.deepEqual(run(native, ["--stdin-path"], inputs[0]), run(process.execPath, [scanner, "--stdin-path"], inputs[0]))
  writeFileSync(join(dir, ".stop-ai-slop.yaml"), "unsupportedOption: true\n")
  assert.equal(run(native, ["--stdin-path"], inputs[0]).status, 2)
  console.log(`native stdin-path: ${inputs.length + 1} comparisons, blocking and invalid-input errors passed`)
} finally { rmSync(dir, { recursive: true, force: true }) }
