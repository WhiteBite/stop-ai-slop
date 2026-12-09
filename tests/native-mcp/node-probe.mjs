// Test-only driver: exercises the real Node handler with a deterministic stub.
import { createInterface } from "node:readline"
import { toolVersion } from "../../skill/scripts/src/runtime/report.mjs"
import { createMcpHandler, mcpToolResult, MAX_MCP_RESPONSE_BYTES } from "../../skill/scripts/src/gate/mcp.mjs"
const handle = createMcpHandler({ version: process.env.MCP_TEST_REAL_VERSION ? toolVersion() : "test-version", callTool: (name, args, protocolVersion) => { if (args?.ruleId === "throw") throw new Error("stub failure"); return mcpToolResult(JSON.stringify({ name: name ?? null, args: args ?? null, protocolVersion: protocolVersion ?? null }), args?.ruleId === "error", protocolVersion) } })
const write = (msg) => process.stdout.write(JSON.stringify(msg) + "\n")
// Mirrors cmdMcp batch pre-validation so the probe covers the same caps.
const invalidBatch = { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } }
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  let msg
  try { msg = JSON.parse(line) } catch { write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); continue }
  if (Array.isArray(msg)) {
    if (!msg.length || msg.length > 4096 || msg.filter((item) => item?.method === "tools/call").length > 32) { write(invalidBatch); continue }
    const allowInitialized = !msg.some((entry) => entry?.method === "initialize")
    const results = []
    let bytes = 2
    for (const item of msg) {
      const response = handle(item, { allowInitialized })
      if (response === null) continue
      bytes += Buffer.byteLength(JSON.stringify(response)) + 1
      if (bytes > MAX_MCP_RESPONSE_BYTES) { write({ jsonrpc: "2.0", id: null, error: { code: -32603, message: "MCP response exceeds 8 MiB" } }); results.length = 0; break }
      results.push(response)
    }
    if (results.length) write(results)
  } else { const result = handle(msg); if (result !== null) write(result) }
}
