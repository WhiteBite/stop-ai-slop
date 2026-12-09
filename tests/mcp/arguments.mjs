#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const dir = mkdtempSync(join(tmpdir(), "slop-mcp-arguments-"))
const engines = [[process.execPath, [resolve("skill/scripts/scan.mjs"), "--mcp"], "Node"]]
if (process.argv[2]) engines.push([resolve(process.argv[2]), ["--mcp"], "native"])
const bad = [
  [{ name: "slop_scan", arguments: null }, null],
  [{ name: "slop_scan", arguments: [] }, null],
  [{ name: "slop_scan", arguments: { paths: ["test.ts"] } }, "unknown tool argument"],
  [{ name: "slop_scan", arguments: { path: null } }, "path must be a string"],
  [{ name: "slop_scan", arguments: { path: 1 } }, "path must be a string"],
  [{ name: "slop_baseline", arguments: { path: "test.ts" } }, "unknown tool argument"],
  [{ name: "slop_explain", arguments: {} }, "ruleId must be a non-empty string"],
  [{ name: "slop_explain", arguments: { ruleId: "" } }, "ruleId must be a non-empty string"],
  [{ name: "slop_explain", arguments: { ruleId: null } }, "ruleId must be a non-empty string"],
  [{ name: "slop_explain", arguments: { ruleId: "multi-line-comment", extra: 1 } }, "unknown tool argument"],
  [{ name: "slop_harness", arguments: { layers: "integrity" } }, "unknown tool argument"],
  [{ name: "slop_harness", arguments: { layer: null } }, "unsupported layer"],
  [{ name: "slop_harness", arguments: { format: null } }, "unsupported format"],
  [{ name: "slop_harness", arguments: { format: "xml" } }, "unsupported format"],
  [{ name: "slop_harness", arguments: { path: null } }, "path must be a string"],
  [{ name: "slop_harness", arguments: { layer: "all", typo: true } }, "unknown tool argument"],
  [{ name: "slop_scan", arguments: JSON.parse('{"__proto__":{}}') }, "unknown tool argument"],
  [{ name: "slop_mcp_lint", arguments: {} }, "provide tools, path, or json"],
  [{ name: "slop_mcp_lint", arguments: { tools: {} } }, "tools must be an array"],
  [{ name: "slop_mcp_lint", arguments: { tools: [], path: "x" } }, "tools, path and json are mutually exclusive"],
  [{ name: "slop_mcp_lint", arguments: { tools: [], format: "bogus" } }, "unsupported format"],
  [{ name: "slop_mcp_lint", arguments: { tools: [], maxBytes: 0 } }, "maxBytes must be a positive number"],
  [{ name: "slop_mcp_lint", arguments: { json: 5 } }, "json must be a string"],
]
const good = [
  { name: "slop_baseline" }, { name: "slop_baseline", arguments: {} },
  { name: "slop_explain", arguments: { ruleId: "multi-line-comment" } },
  { name: "slop_scan", arguments: { path: "test.ts" } },
  { name: "slop_harness", arguments: { path: "test.ts", layer: "integrity", format: "text" } },
  { name: "slop_mcp_lint", arguments: { tools: [{ name: "noop", description: "Does nothing useful here today." }] } },
]
try {
  writeFileSync(join(dir, "test.ts"), "try { fetchData() } catch (e) {}\n")
  for (const [exe, args, label] of engines) {
    const messages = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      ...bad.map(([params], i) => ({ jsonrpc: "2.0", id: 3 + i, method: "tools/call", params })),
      ...good.map((params, i) => ({ jsonrpc: "2.0", id: 3 + bad.length + i, method: "tools/call", params })),
    ]
    const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
    for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
    const result = spawnSync(exe, args, { cwd: dir, env, input: messages.map(JSON.stringify).join("\n") + "\n", encoding: "utf8", timeout: 30000 })
    assert.equal(result.error, undefined, result.error?.message); assert.equal(result.status, 0, `${label}: ${result.stderr}`)
    const responses = new Map(result.stdout.trim().split("\n").map((line) => { const v = JSON.parse(line); return [v.id, v] }))
    assert.equal(responses.size, messages.length - 1, label)
    const tools = responses.get(2).result.tools
    assert.deepEqual(tools.map((tool) => tool.name), ["slop_scan", "slop_explain", "slop_baseline", "slop_harness", "slop_mcp_lint"])
    const properties = { slop_scan: ["path"], slop_explain: ["ruleId"], slop_baseline: [], slop_harness: ["format", "layer", "path"], slop_mcp_lint: ["format", "json", "maxBytes", "path", "tools"] }
    for (const tool of tools) {
      assert.equal(tool.inputSchema.type, "object")
      assert.equal(tool.inputSchema.additionalProperties, false, `${label}: ${tool.name}`)
      assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(), properties[tool.name])
      for (const property of Object.values(tool.inputSchema.properties)) assert.ok(["string", "array", "number"].includes(property.type), `${label}: ${tool.name} ${property.type}`)
    }
    assert.equal(tools.find((t) => t.name === "slop_explain").inputSchema.properties.ruleId.minLength, 1)
    bad.forEach(([params, expected], i) => {
      const response = responses.get(i + 3)
      if (expected === null) {
        assert.equal(response.error?.code, -32602, `${label}: ${JSON.stringify(params)}`)
        assert.equal(response.result, undefined, `${label}: ${JSON.stringify(params)}`)
        return
      }
      assert.equal(response.result?.isError, true, `${label}: ${JSON.stringify(params)}`)
      assert.equal(response.result.content[0].text, expected, `${label}: ${JSON.stringify(params)}`)
    })
    good.forEach((params, i) => assert.notEqual(responses.get(3 + bad.length + i).result?.isError, true, `${label}: ${JSON.stringify(params)}`))
    assert.match(responses.get(3 + bad.length + 4).result.content[0].text, /integrity\/empty-catch/)
    console.log(`${label} MCP arguments: ${bad.length} invalid and ${good.length} valid calls`)
  }
} finally { rmSync(dir, { recursive: true, force: true }) }
