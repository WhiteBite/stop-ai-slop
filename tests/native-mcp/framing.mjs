#!/usr/bin/env node
// Exercise the actual stdio transports, not only the protocol probe.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { createInterface } from "node:readline"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const native = resolve(process.argv[2] ?? "target/debug/stop-ai-slop")
const fixture = mkdtempSync(join(tmpdir(), "slop-mcp-framing-"))
const engines = [
  ["node", process.execPath, [resolve("skill/scripts/scan.mjs"), "--mcp"]],
  ["native", native, ["--mcp"]],
]
try {
  for (const [name, command, args] of engines) {
    const child = spawn(command, args, { cwd: fixture, stdio: ["pipe", "pipe", "pipe"] })
    let stderr = ""
    child.stderr.setEncoding("utf8").on("data", (s) => { stderr += s })
    const exit = once(child, "exit")
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    async function receive() {
      let timer
      try {
        const line = await Promise.race([lines.next(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${name}: response timeout; ${stderr}`)), 15000) })])
        assert.equal(line.done, false, name)
        return JSON.parse(line.value)
      } finally { clearTimeout(timer) }
    }
    async function write(s) { if (!child.stdin.write(s)) await once(child.stdin, "drain") }
    const ping = '{"jsonrpc":"2.0","id":9,"method":"ping"}\n'
    const parseErrors = [
      '{"jsonrpc":"2.0","id":1,"method":"ping","\\u006dethod":"tools/list"}',
      '{"jsonrpc":"2.0","id":1,"method":"ping","params":{"x":1,"x":2}}',
      '{"jsonrpc":"2.0","id":1,"method":"ping","params":{"x":"\\u0000"}}',
      '{"jsonrpc":"2.0","id":1,"method":"ping","params":{"x":"\\ud800"}}',
      '['.repeat(65) + '0' + ']'.repeat(65),
      '[' + '0,'.repeat(100000) + '0]',
      '{"jsonrpc":"2.0","id":1,"method":"ping","params":{"x":1e400}}',
    ]
    try {
      for (const invalid of parseErrors) {
        await write(invalid + "\n" + ping)
        assert.equal((await receive()).error.code, -32700, `${name}: ${invalid.slice(0, 80)}`)
        assert.deepEqual((await receive()).result, {}, name)
      }
      await write(Buffer.concat([Buffer.from([0xff, 0x0a]), Buffer.from(ping)]))
      assert.equal((await receive()).error.code, -32700, `${name}: invalid UTF-8`)
      assert.deepEqual((await receive()).result, {}, name)
      for (const batch of [Array(4097).fill({ jsonrpc: "2.0", id: 1, method: "ping" }), Array(33).fill({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "slop_baseline" } })]) {
        await write(JSON.stringify(batch) + "\n" + ping)
        assert.equal((await receive()).error.code, -32600, name)
        assert.deepEqual((await receive()).result, {}, name)
      }
      await write(JSON.stringify({ jsonrpc: "2.0", id: 88, method: "initialize", params: { protocolVersion: "2025-11-25" } }) + "\n" + JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n")
      assert.equal((await receive()).result.protocolVersion, "2025-11-25", name)
      // Escaping can expand a bounded input file into an oversized response.
      writeFileSync(join(fixture, "stop-ai-slop.baseline.txt"), "fp:" + "\\".repeat(4 * 1024 * 1024 - 3))
      await write(JSON.stringify({ jsonrpc: "2.0", id: 77, method: "tools/call", params: { name: "slop_baseline" } }) + "\n" + ping)
      const oversized = await receive()
      assert.equal(oversized.error.code, -32603, `${name}: single response cap`)
      assert.equal(oversized.id, 77, name)
      assert.deepEqual((await receive()).result, {}, name)
      writeFileSync(join(fixture, "stop-ai-slop.baseline.txt"), Array.from({ length: 16000 }, (_, i) => `file-${String(i).padStart(8, "0")}.ts:${i}`).join("\n"))
      const calls = Array(32).fill({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "slop_baseline" } })
      await write(JSON.stringify(calls) + "\n" + ping)
      assert.equal((await receive()).error.code, -32603, `${name}: response cap`)
      assert.deepEqual((await receive()).result, {}, name)
      const exact = ping.trimEnd() + " ".repeat(4 * 1024 * 1024 - ping.trimEnd().length)
      await write(exact + "\n")
      assert.deepEqual((await receive()).result, {}, `${name}: exact input limit`)
      // A client which never sends a newline still gets the rejection immediately.
      await write("x".repeat(4 * 1024 * 1024 + 1))
      assert.equal((await receive()).error.code, -32600, `${name}: early line cap`)
      await write("ignored tail\n" + ping)
      assert.deepEqual((await receive()).result, {}, name)
      child.stdin.end()
      assert.equal((await exit)[0], 0, stderr)
      assert.equal(stderr, "")
      console.log(`${name} MCP framing: strict JSON, batch/response limits, early line rejection and recovery passed`)
    } finally { child.kill() }
  }
} finally { rmSync(fixture, { recursive: true, force: true }) }
