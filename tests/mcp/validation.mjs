#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const dir = mkdtempSync(join(tmpdir(), "slop-mcp-validation-"))
const cli = resolve("skill/scripts/scan.mjs")
try {
  writeFileSync(join(dir, "test.ts"), "try { fetchData() } catch (e) {}\n")
  const inputs = [
    { name: "slop_harness", arguments: { layer: "integritty" } },
    { name: "slop_harness", arguments: { layer: "" } },
    { name: "slop_harness", arguments: { layer: [] } },
    { name: "slop_harness", arguments: { format: "bogus" } },
    { name: "slop_harness", arguments: { format: 0 } },
    { name: "slop_harness", arguments: { path: 42 } },
    { name: "slop_scan", arguments: { path: false } },
    { name: "slop_scan", arguments: [] },
    { name: "slop_baseline", arguments: "bad" },
    { name: "slop_harness", arguments: { layer: "integrity", format: "text" } },
    { name: "slop_harness", arguments: { layer: null, format: null, path: null } },
    { name: "slop_scan", arguments: { path: "no-such-dir" } },
    { name: "slop_harness", arguments: { path: join(dir, "missing") } },
  ]
  const requests = [{ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2026-07-28" } }, { jsonrpc: "2.0", method: "notifications/initialized" }, ...inputs.map((params, i) => ({ jsonrpc: "2.0", id: i + 1, method: "tools/call", params }))]
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
  const result = spawnSync(process.execPath, [cli, "--mcp"], { cwd: dir, env, input: requests.map(JSON.stringify).join("\n") + "\n", encoding: "utf8", timeout: 30000 })
  assert.equal(result.error, undefined, result.error?.message); assert.equal(result.status, 0, result.stderr)
  const responses = result.stdout.trim().split("\n").map(JSON.parse)
  assert.equal(responses.length, requests.length - 1)
  for (let i = 1; i <= 7; i++) { assert.equal(responses[i].id, i); assert.equal(responses[i].result.isError, true, JSON.stringify(inputs[i - 1])); assert.equal(responses[i].result.resultType, "complete") }
  for (const i of [8, 9]) { assert.equal(responses[i].id, i); assert.equal(responses[i].error?.code, -32602, JSON.stringify(inputs[i - 1])); assert.equal(responses[i].result, undefined) }
  assert.equal(responses[10].result.isError, undefined); assert.match(responses[10].result.content[0].text, /integrity\/empty-catch/)
  assert.equal(responses[11].result.isError, true)
  for (const index of [12, 13]) {
    assert.equal(responses[index].result.isError, true)
    const text = responses[index].result.content[0].text
    assert.match(text, /does not exist/)
    assert.doesNotMatch(text, /rev-parse|ENOENT|spawnSync/)
  }
  console.log("MCP tool validation: invalid scopes and formats fail without reporting a clean scan")
} finally { rmSync(dir, { recursive: true, force: true }) }
