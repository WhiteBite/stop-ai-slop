#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { createInterface } from "node:readline"
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"

const native = resolve(process.argv[2] ?? "target/debug/stop-ai-slop")
const dir = realpathSync(mkdtempSync(join(tmpdir(), "native-mcp-")))
const repo = join(dir, "foreign repo"), nested = join(repo, "nested"), plain = join(dir, "plain")
mkdirSync(nested, { recursive: true }); mkdirSync(plain)
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
const setup = spawnSync("git", ["init", "-q", repo], { encoding: "utf8", env })
assert.equal(setup.status, 0, setup.stderr)
const slop = "const x = 1\n// alpha beta\n// gamma delta\nconst y = 2\ntry { fetchData() } catch (e) {}\n"
writeFileSync(join(nested, "slop.ts"), slop)
writeFileSync(join(plain, "slop.ts"), slop)
writeFileSync(join(plain, "App.tsx"), 'export default function App() {\n  return <img src="/x.png" />\n}\n')
writeFileSync(join(repo, ".stop-ai-slop.yaml"), "rules:\n  multi-line-comment: off\n")
writeFileSync(join(repo, "stop-ai-slop.baseline.txt"), "root.ts:1\nfp:abc\n")
const child = spawn(native, ["--mcp"], { cwd: dir, env, stdio: ["pipe", "pipe", "pipe"] })
let stderr = ""
child.stderr.setEncoding("utf8").on("data", (part) => { stderr += part })
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
let id = 1, assertions = 0
async function receive() {
  let timer
  try {
    const result = await Promise.race([lines.next(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`server did not respond: ${stderr}`)), 15000) })])
    assert.equal(result.done, false); assertions++
    return JSON.parse(result.value)
  } finally { clearTimeout(timer) }
}
async function write(data) { if (!child.stdin.write(data)) await once(child.stdin, "drain") }
async function request(method, params) {
  const n = id++
  await write(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n")
  const response = await receive(); assert.equal(response.id, n); assertions++
  return response
}
async function call(name, args = {}) { return (await request("tools/call", { name, arguments: args })).result }
const text = (result) => result.content[0].text
try {
  await write('{"jsonrpc":"2.0","id":900,'); await write('"method":"ping"}\n')
  assert.deepEqual(await receive(), { jsonrpc: "2.0", id: 900, result: {} })
  await write(JSON.stringify({ jsonrpc: "2.0", method: "initialize", params: { protocolVersion: "2026-07-28" } }) + "\n")
  await write(JSON.stringify({ id: 901, method: "ping" }) + "\n")
  assert.equal((await receive()).error.code, -32600)
  assert.equal((await request("initialize", {})).error.code, -32602)
  const old = await request("initialize", { protocolVersion: "2024-11-05" })
  assert.equal(old.result.protocolVersion, "2024-11-05")
  assert.equal((await request("tools/list", {})).error.code, -32002)
  await write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n")
  const list = await request("tools/list", {})
  assert.deepEqual(list.result.tools.map((tool) => tool.name), ["slop_scan", "slop_explain", "slop_baseline", "slop_harness"])
  const explain = await call("slop_explain", { ruleId: "multi-line-comment" })
  assert.match(text(explain), /multi-line-comment \[error\]/); assert.equal(explain.resultType, undefined)
  assert.equal((await call("slop_explain", { ruleId: "missing" })).isError, true)
  const scan = await call("slop_scan", { path: plain })
  assert.match(text(scan), /multi-line-comment/)
  const configured = await call("slop_scan", { path: nested })
  assert.doesNotMatch(text(configured), /multi-line-comment/)
  assert.match(text(await call("slop_scan", { path: join(plain, "slop.ts") })), /multi-line-comment/)
  writeFileSync(join(plain, "stop-ai-slop.baseline.txt"), "slop.ts:2\n")
  assert.doesNotMatch(text(await call("slop_scan", { path: plain })), /multi-line-comment/)
  rmSync(join(plain, "stop-ai-slop.baseline.txt"))
  assert.match(text(await call("slop_harness", { path: plain, layer: "integrity" })), /integrity\/empty-catch/)
  const all = JSON.parse(text(await call("slop_harness", { path: plain, layer: "all", format: "json" })))
  assert.ok(all.diagnostics.some((item) => item.ruleId === "integrity/empty-catch"))
  assert.ok(!all.diagnostics.some((item) => item.ruleId.startsWith("ui/")))
  const ui = JSON.parse(text(await call("slop_harness", { path: plain, layer: "ui", format: "json" })))
  assert.ok(ui.diagnostics.some((item) => item.ruleId === "ui/a11y-basics"))
  for (const layer of ["integrity", "arch", "drift", "clones", "ui"]) {
    const result = await call("slop_harness", { path: plain, layer, format: "json" })
    assert.notEqual(result.isError, true, `${layer}: ${text(result)}`)
    assert.ok(Array.isArray(JSON.parse(text(result)).diagnostics))
    const flag = layer === "clones" ? "--clones" : `--${layer}`
    const cli = spawnSync(native, [flag, "--format", "json", "."], { cwd: plain, env, encoding: "utf8" })
    assert.ok([0, 1].includes(cli.status), cli.stderr)
    assert.deepEqual(JSON.parse(text(result)), JSON.parse(cli.stdout), `${layer} matches native CLI`)
  }
  assert.match(text(await call("slop_harness", { path: plain, layer: "integrity", format: "text" })), /integrity\/empty-catch/)
  for (const [name, args] of [["slop_harness", { path: plain, layer: "bogus" }], ["slop_harness", { path: plain, format: "bogus" }], ["slop_scan", { path: 5 }], ["slop_scan", { path: join(dir, "absent") }], ["slop_explain", { ruleId: {} }]]) {
    assert.equal((await call(name, args)).isError, true, name)
  }
  assert.equal((await request("tools/call", { name: "bad_tool", arguments: {} })).error.code, -32602)
  // Legacy configVersion 2 keeps unknown-key tolerance; modern configs and rule ids fail.
  writeFileSync(join(plain, ".stop-ai-slop.yaml"), "configVersion: 2\nunknownOption: true\n  nested: ignored\n")
  const tolerant = await call("slop_scan", { path: plain })
  assert.notEqual(tolerant.isError, true)
  assert.match(text(tolerant), /multi-line-comment/)
  assert.match(stderr, /unknown config key "unknownOption"/)
  writeFileSync(join(plain, ".stop-ai-slop.yaml"), "multi-line-comment: off\n")
  assert.equal((await call("slop_scan", { path: plain })).isError, true)
  assert.equal((await call("slop_harness", { path: plain })).isError, true)
  rmSync(join(plain, ".stop-ai-slop.yaml"))
  const repeated = await request("initialize", { protocolVersion: "2026-07-28" })
  assert.equal(repeated.error.code, -32002)
  const typed = await call("slop_baseline")
  assert.equal(typed.resultType, undefined); assert.equal(text(typed), "baseline пуст")
  const group = [{ jsonrpc: "2.0", id: 1001, method: "initialize", params: { protocolVersion: "2026-07-28" } }, { jsonrpc: "2.0", id: 1002, method: "tools/call", params: { name: "slop_baseline" } }]
  await write(JSON.stringify(group) + "\n")
  const batch = await receive()
  assert.equal(batch[0].error.code, -32002); assert.equal(batch[1].result.resultType, undefined)
  await write('{oops\n[]\n{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
  assert.equal((await receive()).error.code, -32700); assert.equal((await receive()).error.code, -32600)
  assert.deepEqual((await request("ping", {})).result, {})
  await write("x".repeat(8 * 1024 * 1024 + 2) + "\n")
  assert.equal((await receive()).error.code, -32600)
  assert.deepEqual((await request("ping", {})).result, {})
  const large = Array.from({ length: 15000 }, (_, i) => `file-${i}.ts:${i}`).join("\n") + "\n"
  writeFileSync(join(dir, "stop-ai-slop.baseline.txt"), large)
  const big = await call("slop_baseline")
  assert.ok(text(big).length > 200000); assert.equal(text(big), large.trimEnd())
  await write('{"jsonrpc":"2.0","id":999,"method":"ping"}')
  child.stdin.end()
  assert.equal((await receive()).id, 999)
  const [code] = await once(child, "exit"); assert.equal(code, 0, stderr)
  assert.ok(stderr.split("\n").every((line) => line === "" || line.includes("unknown config key") || line.includes("malformed config line")), stderr)
  const slow = spawn(native, ["--mcp"], { cwd: dir, env, stdio: ["pipe", "pipe", "pipe"] })
  const slowExit = once(slow, "exit")
  slow.stdout.pause()
  const initSession = JSON.stringify({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2024-11-05" } }) + "\n" + JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n"
  slow.stdin.end(initSession + JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "slop_baseline" } }) + "\n")
  await new Promise((done) => setTimeout(done, 100))
  let slowOutput = ""
  slow.stdout.setEncoding("utf8")
  for await (const chunk of slow.stdout) slowOutput += chunk
  const [slowCode] = await slowExit
  assert.equal(slowCode, 0); assert.equal(text(slowOutput.trim().split("\n").map(JSON.parse)[1].result), large.trimEnd())
  const badBytes = Buffer.concat([Buffer.from([0xff, 0x0a]), Buffer.from('{"jsonrpc":"2.0","id":7,"method":"ping"}\n')])
  const invalid = spawnSync(native, ["--mcp"], { cwd: dir, env, input: badBytes, encoding: "utf8" })
  assert.equal(invalid.status, 0, invalid.stderr)
  const recovered = invalid.stdout.trim().split("\n").map(JSON.parse)
  assert.equal(recovered[0].error.code, -32700); assert.deepEqual(recovered[1].result, {})
  const repoBaseline = spawnSync(native, ["--mcp"], { cwd: nested, env, input: initSession + JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "slop_baseline" } }) + "\n", encoding: "utf8" })
  assert.equal(repoBaseline.status, 0, repoBaseline.stderr)
  assert.equal(text(repoBaseline.stdout.trim().split("\n").map(JSON.parse)[1].result), "root.ts:1\nfp:abc")
  const noNode = spawnSync(native, ["--mcp"], { cwd: plain, env: { ...env, PATH: join(dir, "no-executables") }, input: initSession + JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "slop_scan" } }) + "\n", encoding: "utf8" })
  assert.equal(noNode.status, 0, noNode.stderr); assert.equal(noNode.stdout.trim().split("\n").map(JSON.parse)[1].result.isError, true)
  console.log(`native MCP server: four tools, ${assertions} interactive checks, batches, isolation, oversized input, slow-pipe and large output passed`)
} finally {
  child.kill()
  if (child.exitCode === null && child.signalCode === null) await Promise.race([once(child, "exit"), new Promise((done) => setTimeout(done, 1000))])
  rmSync(dir, { recursive: true, force: true })
}
