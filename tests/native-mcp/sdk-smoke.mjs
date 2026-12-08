#!/usr/bin/env node
// WHY: keep the external SDK optional while making the real-client smoke reproducible.
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

const [binary, sdk] = process.argv.slice(2)
if (!binary || !sdk) throw new Error("usage: node tests/native-mcp/sdk-smoke.mjs <native binary> <sdk package directory>")
const { Client } = await import(pathToFileURL(join(resolve(sdk), "dist/esm/client/index.js")))
const { StdioClientTransport } = await import(pathToFileURL(join(resolve(sdk), "dist/esm/client/stdio.js")))
const dir = mkdtempSync(join(tmpdir(), "slop-mcp-sdk-"))
writeFileSync(join(dir, "a.ts"), "const a = 1\n// alpha beta\n// gamma delta\ntry { fetchData() } catch (e) {}\n")
const transport = new StdioClientTransport({ command: resolve(binary), args: ["--mcp"], cwd: dir, stderr: "pipe", env: { ...process.env, STOP_AI_SLOP_LANG: "en" } })
const client = new Client({ name: "native-mcp-smoke", version: "1.0.0" })
try {
  await client.connect(transport)
  const tools = await client.listTools()
  assert.deepEqual(tools.tools.map((tool) => tool.name), ["slop_scan", "slop_explain", "slop_baseline", "slop_harness", "slop_mcp_lint"])
  const call = (name, args) => client.callTool({ name, arguments: args })
  assert.match((await call("slop_scan", { path: dir })).content[0].text, /multi-line-comment/)
  assert.match((await call("slop_harness", { path: dir, layer: "integrity" })).content[0].text, /integrity\/empty-catch/)
  assert.match((await call("slop_explain", { ruleId: "multi-line-comment" })).content[0].text, /multi-line-comment/)
  assert.equal((await call("slop_baseline", {})).content[0].text, "baseline пуст")
  assert.equal((await call("bad_tool", {})).isError, true)
  console.log("native MCP: SDK client initialization, tool listing, four calls and error passed")
} finally { await client.close(); rmSync(dir, { recursive: true, force: true }) }
