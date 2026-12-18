#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, isAbsolute, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../..", import.meta.url))
const scanner = join(root, "skill/scripts/scan.mjs")
const native = resolve(process.argv[2] ?? "target/debug/stop-ai-slop")
const fixtures = JSON.parse(readFileSync(join(root, "tests/oracle/v2-hook-payload.json"), "utf8"))
const dir = realpathSync(mkdtempSync(join(tmpdir(), "slop-native-hook-")))
let compared = 0, delegated = 0
function run(executable, args, cwd, input, extra = {}) {
  const env = { ...process.env, STOP_AI_SLOP_NO_BREAKER: "1", STOP_AI_SLOP_LANG: "en", ...extra }
  for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key]
  const child = spawnSync(executable, args, { cwd, input, env, encoding: "utf8", timeout: 15000, maxBuffer: 4 * 1024 * 1024 })
  assert.equal(child.error, undefined, child.error?.message)
  assert.equal(child.signal, null)
  return { status: child.status, stdout: child.stdout, stderr: child.stderr }
}
function compare(name, cwd, input, extra = {}) {
  const rust = run(native, ["--pre-tool-native"], cwd, input, extra)
  if (rust.status === 2 && rust.stdout === "" && /could not evaluate this payload/.test(rust.stderr)) {
    delegated++
    return false
  }
  assert.notEqual(rust.status, 75, `${name}: direct invocation must never delegate silently`)
  const node = run(process.execPath, [scanner, "--pre-tool"], cwd, input, extra)
  for (const field of ["status", "stdout", "stderr"]) {
    if (rust[field] !== node[field]) {
      const a = String(rust[field]), b = String(node[field])
      let index = 0
      while (index < a.length && index < b.length && a[index] === b[index]) index++
      console.error(`FAIL ${name}: ${field} differs at ${index}; native=${JSON.stringify(a.slice(Math.max(0, index - 60), index + 100))}; node=${JSON.stringify(b.slice(Math.max(0, index - 60), index + 100))}`)
      break
    }
  }
  assert.deepEqual(rust, node, name)
  compared++
  return true
}
try {
  for (const [index, c] of fixtures.cases.entries()) {
    const cwd = join(dir, `case-${index}`); mkdirSync(cwd)
    for (const [path, content] of Object.entries(c.files)) {
      assert.ok(!isAbsolute(path)); mkdirSync(dirname(join(cwd, path)), { recursive: true }); writeFileSync(join(cwd, path), content)
    }
    if (c.yaml) writeFileSync(join(cwd, ".stop-ai-slop.yaml"), c.yaml)
    for (const lang of ["en", "ru"]) for (const integrity of ["0", "1"]) {
      compare(`${c.name}:${lang}:${integrity}`, cwd, JSON.stringify(c.payload), { STOP_AI_SLOP_LANG: lang, STOP_AI_SLOP_INTEGRITY: integrity })
    }
  }
  const cwd = join(dir, "generated"); mkdirSync(cwd)
  writeFileSync(join(cwd, ".gitattributes"), "special.ts linguist-generated\n")
  assert.ok(compare("gitattributes", cwd, JSON.stringify({ tool_name: "Write", tool_input: { file_path: "special.ts", content: "// first\n// second" } })))
  writeFileSync(join(cwd, "old.ts"), "// @generated\nconst x = 1\n")
  assert.ok(compare("patch-existing-generated", cwd, JSON.stringify({ tool_name: "apply_patch", tool_input: { patch: "*** Update File: old.ts\n+// first\n+// second" } })))
  const nested = join(cwd, "nested"); mkdirSync(nested)
  writeFileSync(join(nested, "a.ts"), "const x = 1\nconst y = 2\n")
  const nestedEdit = { tool_name: "Edit", tool_input: { file_path: "a.ts", old_string: "const y = 2", new_string: "const y = 2\n// first\n// second" }, cwd: nested }
  assert.ok(compare("payload-cwd-relative", cwd, JSON.stringify(nestedEdit)))
  const uiWrite = JSON.stringify({ tool_name: "Write", tool_input: { file_path: "App.tsx", content: "export default function App() { return <div /> }\n" } })
  assert.equal(compare("ui-file-delegates", cwd, uiWrite), false)
  const negative = { tool_name: "MultiEdit", tool_input: { file_path: "a.ts", edits: [{ old_string: "a\nb\nc\nd", new_string: "a" }, { old_string: "a", new_string: "// first\n// second" }] } }
  writeFileSync(join(cwd, "a.ts"), "a\nb\nc\nd")
  assert.equal(compare("negative-position", cwd, JSON.stringify(negative)), false)
  assert.equal(compare("invalid-json", cwd, "{broken"), false)
  assert.equal(compare("lone-surrogate", cwd, '{"tool_name":"Write","tool_input":{"file_path":"a.ts","content":"\\ud800"}}'), false)
  const badUtf16 = Buffer.from([0xff, 0xfe, 0x00, 0xd8]); writeFileSync(join(cwd, "a.ts"), badUtf16)
  assert.equal(compare("unsupported-disk-surrogate", cwd, JSON.stringify({ tool_name: "Write", tool_input: { file_path: "a.ts", content: "x" } })), false)
  const blocked = JSON.stringify({ tool_name: "Write", tool_input: { file_path: "b.ts", content: "// first\n// second\n" } })
  const clean = JSON.stringify({ tool_name: "Write", tool_input: { file_path: "b.ts", content: "const x = 1\n" } })
  const nstate = join(dir, "node-state.json"), rstate = join(dir, "rust-state.json")
  for (const input of [blocked, blocked, blocked, clean, blocked]) {
    const common = { STOP_AI_SLOP_NO_BREAKER: undefined }
    const n = run(process.execPath, [scanner, "--pre-tool"], cwd, input, { ...common, STOP_AI_SLOP_STATE: nstate })
    const r = run(native, ["--pre-tool-native"], cwd, input, { ...common, STOP_AI_SLOP_STATE: rstate })
    assert.deepEqual(r, n, "breaker output")
    const state = (file) => Object.fromEntries(Object.entries(JSON.parse(readFileSync(file, "utf8"))).map(([k, v]) => [k, { ...v, ts: 0 }]))
    assert.deepEqual(state(rstate), state(nstate), "breaker state")
  }
  // Default state path is derived from the resolved repository root and temp dir.
  const ntmp = join(dir, "node-temp"), rtmp = join(dir, "rust-temp"); mkdirSync(ntmp); mkdirSync(rtmp)
  // GetTempPathW on Windows reads TMP then TEMP and never TMPDIR; POSIX reads TMPDIR only.
  const tempEnv = (target) => process.platform === "win32" ? { TMP: target, TEMP: target } : { TMPDIR: target }
  const ndefault = run(process.execPath, [scanner, "--pre-tool"], cwd, blocked, { STOP_AI_SLOP_NO_BREAKER: undefined, STOP_AI_SLOP_STATE: undefined, ...tempEnv(ntmp) })
  const rdefault = run(native, ["--pre-tool-native"], cwd, blocked, { STOP_AI_SLOP_NO_BREAKER: undefined, STOP_AI_SLOP_STATE: undefined, ...tempEnv(rtmp) })
  assert.deepEqual(rdefault, ndefault, "default breaker path")
  const { readdirSync } = await import("node:fs")
  const nodeFiles = readdirSync(ntmp), rustFiles = readdirSync(rtmp)
  assert.deepEqual(rustFiles, nodeFiles); assert.equal(nodeFiles.length, 1)
  for (const [name, payload, tool] of [
    ["unknown-tool-audit", { tool_name: "custom", tool_input: { file_path: "x.ts" } }, "custom"],
    ["patch-audit", { tool_name: "apply_patch", tool_input: {} }, "apply_patch"],
  ]) {
    const input = JSON.stringify(payload), nlog = join(dir, `${name}-node.jsonl`), rlog = join(dir, `${name}-rust.jsonl`)
    const n = run(process.execPath, [scanner, "--pre-tool"], cwd, input, { STOP_AI_SLOP_LOG: nlog })
    const r = run(native, ["--pre-tool-native"], cwd, input, { STOP_AI_SLOP_LOG: rlog })
    assert.deepEqual(r, n, name)
    const records = [nlog, rlog].map((file) => JSON.parse(readFileSync(file, "utf8")))
    for (const record of records) assert.match(record.ts, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    assert.deepEqual(records.map(({ ts, ...record }) => record), [{ verdict: "unevaluated", tool, filePath: null }, { verdict: "unevaluated", tool, filePath: null }])
  }
  const loudFallback = (result) => {
    assert.equal(result.status, 2); assert.equal(result.stdout, "")
    assert.match(result.stderr, /could not evaluate this payload/)
  }
  for (const raw of ['{bad', '{"x":{"ts":1,"count":2,"file":"\\ud800"}}']) {
    writeFileSync(rstate, raw)
    const delegatedState = run(native, ["--pre-tool-native"], cwd, blocked, { STOP_AI_SLOP_NO_BREAKER: undefined, STOP_AI_SLOP_STATE: rstate })
    loudFallback(delegatedState); assert.equal(readFileSync(rstate, "utf8"), raw)
  }
  const weird = '{"12":{"ts":1,"count":1}}'; writeFileSync(rstate, weird)
  const result = run(native, ["--pre-tool-native"], cwd, blocked, { STOP_AI_SLOP_NO_BREAKER: undefined, STOP_AI_SLOP_STATE: rstate })
  loudFallback(result); assert.equal(readFileSync(rstate, "utf8"), weird)
  console.log(`native hook differential: ${compared} comparisons, ${delegated} explicit fallbacks, breaker sequence OK`)
} finally { rmSync(dir, { recursive: true, force: true }) }
