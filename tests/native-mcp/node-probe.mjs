// Test-only driver: exercises the real Node handler with a deterministic stub.
import { createInterface } from "node:readline"
import { toolVersion } from "../../skill/scripts/src/runtime/report.mjs"
import { createMcpHandler, mcpToolResult } from "../../skill/scripts/src/gate/mcp.mjs"
const handle = createMcpHandler({ version: process.env.MCP_TEST_REAL_VERSION ? toolVersion() : "test-version", callTool: (name, args, protocolVersion) => { if (name === "throw") throw new Error("stub failure"); return mcpToolResult(JSON.stringify({ name: name ?? null, args: args ?? null, protocolVersion: protocolVersion ?? null }), name === "error", protocolVersion) } })
const write = (msg) => process.stdout.write(JSON.stringify(msg) + "\n")
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  let msg
  try { msg = JSON.parse(line) } catch { write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); continue }
  if (Array.isArray(msg)) {
    if (!msg.length) write({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } })
    else { const results = msg.map((item) => handle(item, { allowInitialized: !msg.some((entry) => entry?.method === "initialize") })).filter((item) => item !== null); if (results.length) write(results) }
  } else { const result = handle(msg); if (result !== null) write(result) }
}
