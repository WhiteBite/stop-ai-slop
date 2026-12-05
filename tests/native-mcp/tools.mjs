#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { RULES } from "../../skill/scripts/src/rules.mjs"
import { HARNESS_RULES } from "../../skill/scripts/src/runtime/harness-rules.mjs"
import { MCP_PROTOCOLS } from "../../skill/scripts/src/gate/mcp.mjs"

const root = fileURLToPath(new URL("../..", import.meta.url))
const native = resolve(process.argv[2] ?? "target/debug/stop-ai-slop")
const scanner = join(root, "skill/scripts/scan.mjs")
const dir = mkdtempSync(join(tmpdir(), "slop-mcp-tools-"))
const cleanEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete cleanEnv[key]
let comparisons = 0, fallbacks = 0
function run(exe, args, options) {
  const result = spawnSync(exe, args, { encoding: "utf8", timeout: 30000, maxBuffer: 32 * 1024 * 1024, ...options })
  assert.equal(result.error, undefined, result.error?.message)
  assert.equal(result.signal, null)
  return result
}
function compare(cwd, lang, calls, protocols, extraEnv = {}) {
  const env = { ...cleanEnv, STOP_AI_SLOP_LANG: lang, ...extraEnv }
  const messages = [], expected = []
  let id = 1
  for (const protocol of protocols) {
    if (protocol !== null) messages.push({ jsonrpc: "2.0", id: id++, method: "initialize", params: { protocolVersion: protocol } })
    const selected = protocol === null ? null : MCP_PROTOCOLS.includes(protocol) ? protocol : MCP_PROTOCOLS.at(-1)
    for (const call of calls) {
      messages.push({ jsonrpc: "2.0", id, method: "tools/call", params: { name: call.name, arguments: call.arguments } })
      expected.push({ id: id++, call, selected })
    }
  }
  const node = run(process.execPath, [scanner, "--mcp"], { cwd, env, input: messages.map(JSON.stringify).join("\n") + "\n" })
  assert.equal(node.status, 0, node.stderr)
  const responses = new Map(node.stdout.trim().split("\n").map((line) => { const m = JSON.parse(line); return [m.id, m.result] }))
  for (const { id, call, selected } of expected) {
    const request = { ...call, protocolVersion: selected }
    const result = run(native, ["--mcp-tool-native"], { cwd, env, input: JSON.stringify(request) })
    assert.equal(result.status, 0, `${JSON.stringify(request)}: ${result.stderr}`)
    assert.equal(result.stderr, "")
    assert.deepEqual(JSON.parse(result.stdout), responses.get(id), `${lang} ${JSON.stringify(request)}`)
    comparisons++
  }
}
function fallback(cwd, input) {
  const result = run(native, ["--mcp-tool-native"], { cwd, env: cleanEnv, input })
  assert.deepEqual({ status: result.status, stdout: result.stdout, stderr: result.stderr }, { status: 75, stdout: "", stderr: "" }, input)
  fallbacks++
}
try {
  const rules = [...RULES, ...HARNESS_RULES]
  const calls = rules.map(({ id }) => ({ name: "slop_explain", arguments: { ruleId: id } }))
  calls.push(...rules.filter(({ id }) => id.includes("/")).map(({ id }) => ({ name: "slop_explain", arguments: { ruleId: id.split("/").slice(1).join("/") } })))
  calls.push(...["", "unknown", "😀", "__proto__"].map((ruleId) => ({ name: "slop_explain", arguments: { ruleId } })),
    { name: "slop_explain" }, { name: "slop_explain", arguments: null }, { name: "slop_explain", arguments: { ruleId: null } })
  for (const lang of ["ru", "en"]) compare(dir, lang, calls, [null, ...MCP_PROTOCOLS, "unknown-version"])
  const baseline = { name: "slop_baseline" }
  compare(dir, "en", [baseline], [null, ...MCP_PROTOCOLS, "unknown-version"])
  const file = join(dir, "stop-ai-slop.baseline.txt")
  const contents = "# ignored\r\n z.js:5  \r\nfp:abc\nfoo:2\nfp:def\nz.js:5\nfp:abc\ninvalid\na:１２\nfp:\nline\u2028x:3\n\ufeffemoji😀:8\ufeff\ninner:0\n"
  writeFileSync(file, contents)
  compare(dir, "ru", [baseline, { ...baseline, arguments: { path: "/ignored" } }], [null, ...MCP_PROTOCOLS, "unknown-version"])
  assert.equal(readFileSync(file, "utf8"), contents)
  const large = Array.from({ length: 3500 }, (_, i) => `dir-${i}/file: ${i}`.replace(": ", ":") + "\nfp:" + i.toString(16)).join("\n") + "\n"
  writeFileSync(file, large)
  compare(dir, "en", [baseline], [MCP_PROTOCOLS.at(-1)])
  assert.equal(readFileSync(file, "utf8"), large)
  const repo = join(dir, "git repo 😀"), nested = join(repo, "nested")
  mkdirSync(nested, { recursive: true })
  const init = run("git", ["init", "-q", repo], { cwd: dir, env: cleanEnv })
  assert.equal(init.status, 0, init.stderr)
  writeFileSync(join(repo, "stop-ai-slop.baseline.txt"), "root:1\nfp:root\nroot:1\n")
  writeFileSync(join(nested, "stop-ai-slop.baseline.txt"), "nested:1\n")
  compare(nested, "en", [baseline], [null, ...MCP_PROTOCOLS])
  const missingGit = run(native, ["--mcp-tool-native"], { cwd: nested, env: { ...cleanEnv, PATH: join(dir, "missing-path") }, input: JSON.stringify(baseline) })
  assert.equal(missingGit.status, 75, "missing git must trigger fallback")
  for (const input of ["{", '{"name":"slop_explain","arguments":{"ruleId":"\\ud800"}}', JSON.stringify({ name: "slop_explain", arguments: { ruleId: 1 } }), JSON.stringify({ name: "slop_explain", arguments: { ruleId: [] } }), JSON.stringify({ name: "slop_explain", arguments: { ruleId: {} } }), JSON.stringify({ name: "slop_scan" }), JSON.stringify({ name: "slop_harness" }), JSON.stringify({ name: "unknown" }), "null"]) fallback(dir, input)
  writeFileSync(file, Buffer.from([0xff, 0xfe, 0x00]))
  fallback(dir, JSON.stringify(baseline))
  rmSync(file); mkdirSync(file)
  fallback(dir, JSON.stringify(baseline))
  console.log(`native MCP tools: ${comparisons} Node comparisons, ${fallbacks} explicit unsupported cases`)
} finally { rmSync(dir, { recursive: true, force: true }) }
