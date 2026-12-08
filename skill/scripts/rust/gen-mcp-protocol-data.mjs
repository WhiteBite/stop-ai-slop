#!/usr/bin/env node
// WHY: derive the native catalogue from Node rather than maintaining a second registry.
import { fileURLToPath } from "node:url"
import { MCP_PROTOCOLS, MCP_TOOLS, RESULT_TYPE_PROTOCOLS } from "../src/gate/mcp.mjs"
import { runGenerator } from "../lib/run-generator.mjs"

const target = fileURLToPath(new URL("../../../crates/slop-cli/src/mcp_protocol_data.json", import.meta.url))
const content = JSON.stringify({ protocols: MCP_PROTOCOLS, resultTypeProtocols: [...RESULT_TYPE_PROTOCOLS], tools: MCP_TOOLS }, null, 2) + "\n"
runGenerator({ name: "gen-mcp-protocol-data", target, content, wrote: "mcp protocol data: written", inSync: "mcp protocol data: in sync", outOfSync: "mcp protocol data: out of sync" })
