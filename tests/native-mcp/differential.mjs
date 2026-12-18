#!/usr/bin/env node
// This tests protocol behavior with stub tools, not native MCP tool behavior.
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { createInterface } from "node:readline"
import { once } from "node:events"
import { MCP_PROTOCOLS } from "../../skill/scripts/src/gate/mcp.mjs"

const bin = process.argv[2]
if (!bin) throw new Error("usage: node tests/native-mcp/differential.mjs <probe binary>")
const nodeProbe = "tests/native-mcp/node-probe.mjs"
const call = (id, name = "slop_scan", args = {}) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } })
const init = (id, version) => ({ jsonrpc: "2.0", id, method: "initialize", params: { protocolVersion: version } })
const cases = [
  "", "  ", "{", "null", "true", '"foo"', "42", "[]", "[null,1,{},[]]",
  JSON.stringify([{ method: "notifications/initialized", id: 1 }, { method: "notifications/cancelled" }]),
  JSON.stringify({ id: null, method: "unknown" }), JSON.stringify({ method: "unknown" }),
  JSON.stringify({ method: "ping" }), JSON.stringify({ id: 0, method: "ping" }),
  JSON.stringify(call(50)), JSON.stringify(init(51, MCP_PROTOCOLS[0])), JSON.stringify(call(52)),
  JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
  JSON.stringify({ id: "list", method: "tools/list" }), JSON.stringify(call(2)),
  JSON.stringify(call(3, "error", { x: [true, null, 4] })), JSON.stringify(call(99, "slop_explain", { ruleId: "throw" })),
  ...MCP_PROTOCOLS.flatMap((p, i) => [JSON.stringify(init(i, p)), JSON.stringify(call(i, "slop_explain", { ruleId: "x" }))]),
  JSON.stringify(init(4, "unknown")), JSON.stringify(call(5)),
  JSON.stringify([{ ...init(6, MCP_PROTOCOLS[0]) }, call(7), init(8, MCP_PROTOCOLS.at(-1)), call(9)]),
  JSON.stringify({ id: [1, 2], method: "ping" }), JSON.stringify({ id: false, method: 3 }),
  JSON.stringify({ id: {}, method: "tools/call", params: null }),
  JSON.stringify({ id: "", method: "initialize", params: null }),
  JSON.stringify({ id: 10, method: "initialize", params: { protocolVersion: null } }),
  JSON.stringify({ id: 11, method: "initialize", params: { protocolVersion: [MCP_PROTOCOLS[0]] } }),
  JSON.stringify([{ method: "notifications/cancelled" }, { id: 1, method: "ping" }, 42]),
]
// Valid envelopes and edge cases cover the stricter reference protocol.
for (const id of [0, -1, "", "x", 9007199254740991, -9007199254740991, null, true, {}, [], 1.5, 9007199254740992]) {
  cases.push(JSON.stringify({ jsonrpc: "2.0", id, method: "ping" }))
}
cases.push(...[
  { jsonrpc: "2.0", method: "initialize", params: { protocolVersion: MCP_PROTOCOLS.at(-1) } },
  { jsonrpc: "2.0", method: "tools/call", params: { name: "throw" } },
  { jsonrpc: "2.0", id: 41, method: "notifications/initialized" },
  { jsonrpc: "2.0", id: 42, method: "initialize", params: null },
  { jsonrpc: "2.0", id: 43, method: "initialize", params: { protocolVersion: "" } },
  { jsonrpc: "2.0", id: 44, method: "tools/call", params: { name: "" } },
  { jsonrpc: "2.0", id: 45, method: "ping", params: [] },
].map(JSON.stringify))
// Deterministic mixtures exercise state transitions and batches in one session.
const methods = ["initialize", "ping", "tools/list", "tools/call", "notifications/initialized", "notifications/cancelled", "missing"]
const versions = [...MCP_PROTOCOLS, "unsupported", null]
for (let i = 0; i < 240; i++) {
  const item = (n) => ({ jsonrpc: "2.0", ...(n % 4 === 0 ? {} : { id: n }), method: methods[n % methods.length], params: { protocolVersion: versions[n % versions.length], name: n % 13 === 0 ? "throw" : n % 9 === 0 ? "error" : "stub", arguments: { value: n } } })
  cases.push(JSON.stringify(i % 3 === 0 ? [item(i), item(i + 1), item(i + 2)] : item(i)))
}
const input = cases.join("\n") + "\n"
function run(command, args, source = input, env = process.env) {
  const result = spawnSync(command, args, { input: source, env, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 })
  assert.equal(result.status, 0, result.stderr || result.error?.message)
  return result.stdout.trim().split("\n").map(JSON.parse)
}
const expected = run(process.execPath, [nodeProbe])
const actual = run(bin, [])
assert.deepEqual(actual, expected)
assert.equal(actual.find((r) => r.id === 99).result.content[0].text, "stub failure")
assert.equal(actual.find((r) => r.id === 99).result.isError, true)
const batch = actual.find((r) => Array.isArray(r) && r.some((x) => x.id === 9))
assert.equal(batch.find((r) => r.id === 6).error.code, -32002)
assert.equal(batch.find((r) => r.id === 7).result.resultType, undefined)
assert.equal(batch.find((r) => r.id === 8).error.code, -32002)
assert.equal(batch.find((r) => r.id === 9).result.resultType, undefined)
assert.equal(actual.find((r) => r.id === 50).error.code, -32002)
assert.equal(actual.find((r) => r.id === 52).error.code, -32002)

// WHY: verify that extracting the handler did not change the real CLI transport.
const realInput = ["{", "[]", "null", JSON.stringify(init(1, MCP_PROTOCOLS[0])), JSON.stringify({ id: "list", method: "tools/list" }), JSON.stringify([{ method: "notifications/initialized" }, { id: 2, method: "ping" }, { id: 3, method: "bogus" }]), JSON.stringify(init(4, "unsupported"))].join("\n") + "\n"
const reference = run(process.execPath, ["skill/scripts/scan.mjs", "--mcp"], realInput)
const extracted = run(process.execPath, [nodeProbe], realInput, { ...process.env, MCP_TEST_REAL_VERSION: "1" })
assert.deepEqual(extracted, reference)

// Check interactive flushing and state on an open pipe, not just EOF processing.
const child = spawn(bin, [], { stdio: ["pipe", "pipe", "pipe"] })
let stderr = ""
child.stderr.setEncoding("utf8").on("data", (part) => { stderr += part })
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
async function exchange(message) {
  child.stdin.write(JSON.stringify(message) + "\n")
  let timer
  try {
    const answer = await Promise.race([lines.next(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("probe did not flush response")), 5000) })])
    assert.equal(answer.done, false)
    return JSON.parse(answer.value)
  } finally { clearTimeout(timer) }
}
try {
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n" + JSON.stringify({ jsonrpc: "2.0", method: "unknown" }) + "\n")
  assert.equal((await exchange(init(1, MCP_PROTOCOLS[0]))).result.protocolVersion, MCP_PROTOCOLS[0])
  assert.equal((await exchange(call(2))).error.code, -32002)
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n")
  assert.equal((await exchange(call(4))).result.resultType, undefined)
  assert.equal((await exchange(init(3, MCP_PROTOCOLS.at(-1)))).error.code, -32002)
  assert.equal((await exchange(call(5))).result.resultType, undefined)
  child.stdin.end()
  const [code] = await once(child, "exit")
  assert.equal(code, 0, stderr)
} finally { child.kill() }
console.log(`mcp protocol probe: ${cases.length} lines compared, interactive negotiation and Node CLI transport passed (stub tools only)`)
