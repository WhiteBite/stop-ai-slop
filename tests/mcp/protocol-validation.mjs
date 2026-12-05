#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { resolve } from "node:path"
import { createMcpHandler } from "../../skill/scripts/src/gate/mcp.mjs"
let calls = 0
const handle = createMcpHandler({ version: "test", callTool: () => { calls++; return { content: [] } } })
const call = { jsonrpc: "2.0", method: "tools/call", params: { name: "slop_scan" } }
for (const value of [null, 42, [], {}, { method: "ping", id: 1 }, { jsonrpc: "1.0", method: "ping", id: 1 }, { jsonrpc: "2.0", method: 1, id: 1 }, ...[null, true, {}, [], 1.2, Number.MAX_SAFE_INTEGER + 1].map((id) => ({ ...call, id }))]) {
  assert.equal(handle(value)?.error?.code, -32600, JSON.stringify(value))
}
assert.equal(handle(call), null)
assert.equal(handle({ jsonrpc: "2.0", method: "initialize", params: { protocolVersion: "2024-11-05" } }), null)
assert.equal(handle({ jsonrpc: "2.0", method: "notifications/initialized", id: 1 }).error.code, -32600)
for (const msg of [{ ...call, id: 1, params: [] }, { ...call, id: 2, params: {} }, { jsonrpc: "2.0", id: 3, method: "initialize" }, { jsonrpc: "2.0", id: 4, method: "initialize", params: { protocolVersion: 42 } }]) assert.equal(handle(msg).error.code, -32602)
assert.equal(calls, 0)
assert.equal(handle({ ...call, id: 0 }).error.code, -32002); assert.equal(calls, 0)
assert.equal(handle({ jsonrpc: "2.0", id: 8, method: "initialize", params: { protocolVersion: "2024-11-05" } }).result.protocolVersion, "2024-11-05")
assert.equal(handle({ ...call, id: 0 }).error.code, -32002)
assert.equal(handle({ jsonrpc: "2.0", method: "notifications/initialized", params: [] }), null)
assert.equal(handle({ ...call, id: 0 }).error.code, -32002)
assert.equal(handle({ jsonrpc: "2.0", method: "notifications/initialized" }), null)
assert.equal(handle({ ...call, id: 0 }).id, 0); assert.equal(calls, 1)
assert.equal(handle({ jsonrpc: "2.0", id: 9, method: "initialize", params: { protocolVersion: "2026-07-28" } }).error.code, -32002)
assert.equal(handle({ jsonrpc: "2.0", id: "a", method: "ping" }).id, "a")
const input = [
  call, { ...call, id: false }, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } },
  { jsonrpc: "2.0", method: "notifications/initialized" },
  { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "slop_explain", arguments: { ruleId: ["changelog-marker"] } } },
  [{ ...call }, { jsonrpc: "2.0", id: "ping", method: "ping" }, { ...call, id: {}, params: {} }],
  { jsonrpc: "2.0", id: 3, method: "ping" },
].map(JSON.stringify).join("\n") + "\n"
const out = spawnSync(process.execPath, [resolve("skill/scripts/scan.mjs"), "--mcp"], { input, encoding: "utf8", timeout: 30000 })
assert.equal(out.status, 0, out.stderr)
const responses = out.stdout.trim().split("\n").map(JSON.parse)
assert.equal(responses.length, 5); assert.equal(responses[0].error.code, -32600)
assert.equal(responses[1].id, 1); assert.equal(responses[2].result.isError, true)
assert.equal(responses[3].length, 2); assert.equal(responses[3][0].id, "ping"); assert.equal(responses[3][1].error.code, -32600)
assert.equal(responses[4].id, 3)
console.log("MCP: JSON-RPC envelopes, ids, notification isolation and continued sessions passed")
