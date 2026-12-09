// Regenerates cases.jsonl: defines the request sequence and captures expected responses from the Node reference probe.
import { spawnSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const V = ["2024-11-05", "2025-11-25", "2026-07-28"]
const req = (id, method, params) => ({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) })
const note = (method, params) => ({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) })
const call = (id, name, args) => req(id, "tools/call", { name, arguments: args })
const init = (id, v) => req(id, "initialize", { protocolVersion: v })
const modernMeta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} }
const modernParams = { _meta: modernMeta }

// "tool" cases reach callTool; live text is compared only when liveText is set.
const cases = []
const add = (name, send, meta = {}) => cases.push({ name, send, ...meta })

// --- session 1: negotiation, readiness gates, protocol errors ---
add("ping before initialize", req(1, "ping"))
add("tools/list before initialize", req(2, "tools/list"))
add("unknown method before initialize", req(3, "bogus"))
add("initialize without params", req(4, "initialize"))
add("initialize null protocolVersion", req(5, "initialize", { protocolVersion: null }))
add("initialize empty protocolVersion", req(6, "initialize", { protocolVersion: "" }))
add("initialize array protocolVersion", req(7, "initialize", { protocolVersion: [V[0]] }))
add("initialize 2024-11-05", init(8, V[0]))
add("second initialize rejected", init(9, V[1]))
add("tools/call before initialized notification", call(10, "slop_explain", { ruleId: "multi-line-comment" }))
add("notifications/initialized", note("notifications/initialized"), { noResponse: true })
add("tools/list after ready", req(11, "tools/list"))
add("repeat initialized notification", note("notifications/initialized"), { noResponse: true })
add("ping with empty params", req(12, "ping", {}))
add("ping with null params", req(13, "ping", null))
add("ping with array params", req(14, "ping", []))
add("ping without id", note("ping"), { noResponse: true })
add("notifications/cancelled", note("notifications/cancelled"), { noResponse: true })
add("notification with id is invalid", req(15, "notifications/initialized"))
add("notifications/cancelled with id", req(16, "notifications/cancelled"))
add("unknown method after ready", req(17, "bogus"))

// --- tool calls: validation errors and successes (liveText where texts match) ---
add("explain valid rule", call(20, "slop_explain", { ruleId: "multi-line-comment" }), { tool: true, liveText: true })
add("explain missing ruleId", call(21, "slop_explain", {}), { tool: true, liveText: true })
add("explain empty ruleId", call(22, "slop_explain", { ruleId: "" }), { tool: true, liveText: true })
add("explain non-string ruleId", call(23, "slop_explain", { ruleId: 5 }), { tool: true, liveText: true })
add("explain unknown rule", call(24, "slop_explain", { ruleId: "no-such-rule" }), { tool: true, liveText: true })
add("arguments as array", call(25, "slop_explain", [1, 2]), { tool: true, liveText: true })
add("arguments as string", call(26, "slop_explain", "x"), { tool: true, liveText: true })
add("arguments null", call(27, "slop_explain", null), { tool: true, liveText: true })
add("unknown tool argument", call(28, "slop_scan", { path: ".", extra: 1 }), { tool: true, liveText: true })
add("scan path non-string", call(29, "slop_scan", { path: 5 }), { tool: true, liveText: true })
add("scan missing path", call(30, "slop_scan", { path: "definitely-missing-dir" }), { tool: true, liveText: true })
add("harness bad layer", call(31, "slop_harness", { layer: "bogus" }), { tool: true, liveText: true })
add("harness non-string layer", call(32, "slop_harness", { layer: 5 }), { tool: true, liveText: true })
add("harness bad format", call(33, "slop_harness", { format: "bogus" }), { tool: true, liveText: true })
add("harness layer on scan tool", call(34, "slop_scan", { layer: "all" }), { tool: true, liveText: true })
add("unknown tool", call(35, "bogus-tool", {}), { tool: true, liveText: true })
add("baseline empty", call(36, "slop_baseline", {}), { tool: true, liveText: true })
add("baseline rejects arguments", call(37, "slop_baseline", { path: "/x" }), { tool: true, liveText: true })
add("scan cwd", call(38, "slop_scan", {}), { tool: true, liveText: true })
add("scan single file", call(39, "slop_scan", { path: "slop.ts" }), { tool: true, liveText: true })
add("harness integrity agent", call(40, "slop_harness", { path: ".", layer: "integrity", format: "agent" }), { tool: true })
add("harness json format", call(41, "slop_harness", { path: ".", layer: "clones", format: "json" }), { tool: true })
add("stub throw is isError", call(42, "slop_explain", { ruleId: "throw" }), { tool: true })
add("stub error flag is isError", call(43, "slop_explain", { ruleId: "error" }), { tool: true })
add("tools/call missing name", req(44, "tools/call", { arguments: {} }))
add("tools/call empty name", req(45, "tools/call", { name: "" }))
add("tools/call null params", req(46, "tools/call", null))
add("tools/call array params", req(47, "tools/call", []))
add("mcp lint inline tools", call(48, "slop_mcp_lint", { tools: [{ name: "get_user", description: "Get user", inputSchema: { type: "object", properties: { id: { type: "string" } } } }] }), { tool: true })
add("mcp lint bad tools arg", call(49, "slop_mcp_lint", { tools: {} }), { tool: true })
add("mcp lint no source", call(50, "slop_mcp_lint", {}), { tool: true })

// --- batches ---
add("batch ping notification unknown", [req(50, "ping"), note("notifications/cancelled"), req(51, "bogus")])
add("batch with primitive item", [note("notifications/cancelled"), req(52, "ping"), 42])
add("batch duplicate method calls", [call(53, "slop_explain", { ruleId: "multi-line-comment" }), call(54, "slop_explain", { ruleId: "no-such-rule" })], { tool: true, liveText: true })
add("empty batch", { raw: "[]" })
add("batch notifications only", [note("notifications/cancelled"), note("notifications/initialized")], { noResponse: true })

// --- malformed JSON (raw lines) ---
add("raw open brace", { raw: "{" })
add("raw trailing garbage", { raw: '{"jsonrpc":"2.0","id":60,"method":"ping"} x' })
add("raw not json", { raw: "not json" })
add("raw null", { raw: "null" })
add("raw number", { raw: "42" })
add("raw string", { raw: '"text"' })
add("raw boolean", { raw: "true" })
add("raw duplicate keys", { raw: '{"jsonrpc":"2.0","id":1,"method":"ping","id":61}' }, { live: false })

// --- id edge cases ---
for (const id of [null, true, 1.5, {}, [], 9007199254740992, -9007199254740991, "str-id", 0, -1, 9007199254740991]) {
  add(`id edge ${JSON.stringify(id)}`, { jsonrpc: "2.0", id, method: "ping" })
}

// --- fresh sessions: initialize inside batch, per-version resultType ---
add("batch init+notify+call", [init(90, V[1]), note("notifications/initialized"), call(91, "slop_explain", { ruleId: "multi-line-comment" }), req(92, "ping")], { reset: true, tool: true, liveText: true })
add("call still not ready after batch", call(93, "slop_explain", { ruleId: "multi-line-comment" }), { tool: true, liveText: true })
add("notify again then call", [note("notifications/initialized"), call(94, "slop_explain", { ruleId: "multi-line-comment" })], { tool: true, liveText: true })

for (const [i, v] of V.entries()) {
  add(`session ${v} initialize`, init(100 + i, v), { reset: true })
  add(`session ${v} initialized`, note("notifications/initialized"), { noResponse: true })
  add(`session ${v} resultType`, [call(110 + i, "slop_explain", { ruleId: "multi-line-comment" }), call(120 + i, "slop_explain", { ruleId: "no-such-rule" })], { tool: true, liveText: true })
}
add("session unknown version initialize", init(130, "2099-01-01"), { reset: true })
add("session unknown version initialized", note("notifications/initialized"), { noResponse: true })
add("session unknown version negotiates latest", call(131, "slop_explain", { ruleId: "multi-line-comment" }), { tool: true, liveText: true })

add("modern discover without initialize", req(150, "server/discover", modernParams), { reset: true })
add("modern tools/list stateless", req(151, "tools/list", modernParams))
add("modern tools/call stateless", req(152, "tools/call", { ...modernParams, name: "slop_explain", arguments: { ruleId: "multi-line-comment" } }), { tool: true, liveText: true })
add("modern unsupported version", req(153, "tools/list", { _meta: { ...modernMeta, "io.modelcontextprotocol/protocolVersion": "2999-01-01" } }))
add("modern missing clientCapabilities", req(154, "tools/list", { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } }))
add("modern absent meta still legacy-gated", req(155, "tools/list"))

// --- live-only fixture cases ---
add("fixture session initialize", init(140, V[2]), { reset: true })
add("fixture session initialized", note("notifications/initialized"), { noResponse: true })
add("scan bad config", call(141, "slop_scan", { path: "badconfig" }), { tool: true })
add("scan unknown config key tolerated", call(142, "slop_scan", { path: "unknowncfg" }), { tool: true, liveText: true })

// Capture expectations session by session.
const probe = fileURLToPath(new URL("../../native-mcp/node-probe.mjs", import.meta.url))
const out = []
let session = []
const flush = () => {
  if (!session.length) return
  const input = session.map((c) => (typeof c.send === "string" ? c.send : c.send && c.send.raw !== undefined ? c.send.raw : JSON.stringify(c.send))).join("\n") + "\n"
  const result = spawnSync(process.execPath, [probe], { input, encoding: "utf8" })
  if (result.status !== 0) throw new Error(`probe failed: ${result.stderr}`)
  const responses = result.stdout.trim() === "" ? [] : result.stdout.trim().split("\n").map(JSON.parse)
  let index = 0
  for (const c of session) {
    const expect = c.noResponse ? null : (responses[index++] ?? null)
    if (!c.noResponse && expect === null) throw new Error(`missing response for ${c.name}`)
    const { noResponse, ...rest } = c
    out.push({ ...rest, expect })
  }
  if (index !== responses.length) throw new Error(`unconsumed responses in session (${index}/${responses.length})`)
  session = []
}
for (const c of cases) {
  if (c.reset) flush()
  session.push(c)
}
flush()
writeFileSync(fileURLToPath(new URL("./cases.jsonl", import.meta.url)), out.map((c) => JSON.stringify(c)).join("\n") + "\n")
console.log(`wrote ${out.length} cases`)
