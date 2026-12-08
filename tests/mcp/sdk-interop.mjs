#!/usr/bin/env node
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"
import { pathToFileURL } from "node:url"

const sdk = process.env.SLOP_TEST_MCP_SDK
if (!sdk) { console.log("MCP SDK interop: skipped (set SLOP_TEST_MCP_SDK)"); process.exit(0) }
const pkg = JSON.parse(readFileSync(join(sdk, "package.json"), "utf8"))
assert.equal(pkg.name, "@modelcontextprotocol/sdk")
const { Client } = await import(pathToFileURL(join(sdk, "dist/esm/client/index.js")))
const { StdioClientTransport } = await import(pathToFileURL(join(sdk, "dist/esm/client/stdio.js")))
const fixture = mkdtempSync(join(tmpdir(), "slop-mcp-sdk-"))
const scanner = resolve("skill/scripts/scan.mjs"), native = process.env.SLOP_TEST_NATIVE_BIN
const engines = [{ name: "node", command: process.execPath, args: [scanner, "--mcp"] }]
if (native) engines.push({ name: "native", command: resolve(native), args: ["--mcp"] })
writeFileSync(join(fixture, "a.ts"), "const x = 1\n// alpha beta\n// gamma delta\ntry { work() } catch (e) {}\n")
writeFileSync(join(fixture, "stop-ai-slop.baseline.txt"), "old.ts:1\n")
try {
  for (const engine of engines) {
    const client = new Client({ name: "stop-ai-slop-sdk-test", version: "1.0.0" }, { capabilities: {} })
    const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
    for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
    const transport = new StdioClientTransport({ command: engine.command, args: engine.args, cwd: fixture, env, stderr: "pipe" })
    let stderr = ""; transport.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk })
    try {
      await client.connect(transport, { timeout: 10000 })
      assert.equal(client.getServerVersion().name, "stop-ai-slop")
      assert.ok(client.getServerCapabilities().tools)
      const { tools } = await client.listTools(undefined, { timeout: 10000 })
      assert.deepEqual(tools.map((tool) => tool.name), ["slop_scan", "slop_explain", "slop_baseline", "slop_harness", "slop_mcp_lint"])
      const [explain, baseline, scan, harness, missing] = await Promise.all([
        client.callTool({ name: "slop_explain", arguments: { ruleId: "multi-line-comment" } }),
        client.callTool({ name: "slop_baseline", arguments: {} }),
        client.callTool({ name: "slop_scan", arguments: {} }),
        client.callTool({ name: "slop_harness", arguments: { layer: "integrity", format: "json" } }),
        client.callTool({ name: "slop_explain", arguments: {} }),
      ])
      assert.match(explain.content[0].text, /multi-line-comment/)
      assert.match(baseline.content[0].text, /old\.ts:1/)
      assert.match(scan.content[0].text, /multi-line-comment/)
      assert.ok(JSON.parse(harness.content[0].text).diagnostics.some((d) => d.ruleId === "integrity/empty-catch"))
      assert.equal(missing.isError, true)
      console.log(`MCP SDK ${pkg.version}: ${engine.name} initialized, listed tools, concurrent calls and errors passed`)
    } finally { await client.close() }
    assert.equal(stderr, "")
  }
} finally { rmSync(fixture, { recursive: true, force: true }) }
