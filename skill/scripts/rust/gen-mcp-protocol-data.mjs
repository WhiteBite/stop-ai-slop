#!/usr/bin/env node
// WHY: derive the test catalogue from Node rather than maintaining a second registry.
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { MCP_PROTOCOLS, MCP_TOOLS, RESULT_TYPE_PROTOCOLS } from "../src/gate/mcp.mjs"

const target = fileURLToPath(new URL("../../../crates/slop-cli/examples/mcp_protocol_probe/protocol-data.json", import.meta.url))
const content = JSON.stringify({ protocols: MCP_PROTOCOLS, resultTypeProtocols: [...RESULT_TYPE_PROTOCOLS], tools: MCP_TOOLS }, null, 2) + "\n"
if (process.argv[2] === "--write") { writeFileSync(target, content); console.log("mcp protocol data: written") }
else if (process.argv[2] === "--check") {
  if (readFileSync(target, "utf8") !== content) { console.error("mcp protocol data: out of sync"); process.exitCode = 1 }
  else console.log("mcp protocol data: in sync")
} else { console.error("usage: gen-mcp-protocol-data.mjs --write | --check"); process.exitCode = 2 }
