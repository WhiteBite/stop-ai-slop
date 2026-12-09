#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { PassThrough } from "node:stream"
import { serializeMcpResponse } from "../../skill/scripts/src/gate/mcp.mjs"
import { readInputStream } from "../../skill/scripts/src/gate/input.mjs"

const root = mkdtempSync(join(tmpdir(), "slop-input-sec-")), cli = resolve("skill/scripts/scan.mjs"), limit = 4 * 1024 * 1024
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
const run = (args, input) => spawnSync(process.execPath, [cli, ...args], { cwd: root, env, input, encoding: "utf8", timeout: 20000, maxBuffer: 8 * 1024 * 1024 })
try {
  const modes = [["--pre-tool"], ["--stdin-path"], ["--stop-check", "--no-receipt-required"], ["--prose", "--pr-body"]]
  for (const args of modes) {
    const boundary = run(args, "{}" + " ".repeat(limit - 2)); assert.equal(boundary.error, undefined, `${args}: ${boundary.error?.message}`); assert.equal(boundary.status, 0, `${args}: ${boundary.stderr}`)
    for (const [name, input, pattern] of [["oversize", " ".repeat(limit + 1), /exceeds 4 MiB/], ["invalid", Buffer.from([0xff]), /UTF-8/], ["nul", Buffer.from([0]), /NUL/]]) {
      const out = run(args, input)
      // An early close may cause EPIPE in the sending parent after the child rejected input.
      if (out.error) assert.equal(out.error.code, "EPIPE", `${args} ${name}: ${out.error.message}`)
      assert.equal(out.status, 2, `${args} ${name}: ${out.stdout} ${out.stderr}`); assert.match(out.stderr, pattern)
    }
  }
  const stream = new PassThrough(), timed = readInputStream(stream, { timeoutMs: 50 })
  await assert.rejects(timed, /timed out/); assert.equal(stream.destroyed, true)
  const failing = new PassThrough(), read = readInputStream(failing, { timeoutMs: 1000 })
  failing.destroy(new Error("injected")); await assert.rejects(read, /injected/)
  const largeReply = JSON.parse(serializeMcpResponse({ jsonrpc: "2.0", id: 123, result: { text: "x".repeat(8 * 1024 * 1024) } }))
  assert.equal(largeReply.id, 123); assert.equal(largeReply.error.code, -32603)
  const mcp = (data) => { const out = run(["--mcp"], data); assert.equal(out.error, undefined, out.error?.message); assert.equal(out.status, 0, out.stderr); return out.stdout.trim().split("\n").filter(Boolean).map(JSON.parse) }
  const ping = JSON.stringify({ jsonrpc: "2.0", id: 7, method: "ping" })
  const rows = mcp(Buffer.concat([Buffer.from("x".repeat(limit + 1) + "\n"), Buffer.from([0xff, 10]), Buffer.from([0, 10]), Buffer.from(ping)]))
  assert.equal(rows.length, 4); assert.match(rows[0].error.message, /exceeds/); assert.equal(rows[1].error.code, -32700); assert.equal(rows[2].error.code, -32700); assert.deepEqual(rows[3].result, {})
  assert.deepEqual(mcp(" ".repeat(limit) + "\n" + ping + "\n")[0].result, {})
  const tooMany = Array.from({ length: 4097 }, (_, id) => ({ jsonrpc: "2.0", id, method: "ping" }))
  const batch = mcp(JSON.stringify(tooMany) + "\n" + ping + "\n"); assert.equal(batch[0].error.code, -32600); assert.deepEqual(batch[1].result, {})
  const tools = Array.from({ length: 33 }, (_, id) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "slop_explain", arguments: { ruleId: "multi-line-comment" } } }))
  const tooManyTools = mcp(JSON.stringify(tools) + "\n" + ping + "\n")
  assert.equal(tooManyTools[0].error.code, -32600); assert.deepEqual(tooManyTools[1].result, {})
  const utf = JSON.stringify({ jsonrpc: "2.0", id: "emoji-😀", method: "ping" })
  const split = new PassThrough(), promised = readInputStream(split, { timeoutMs: 1000 }), bytes = Buffer.from(utf)
  const index = bytes.indexOf(Buffer.from("😀")); split.write(bytes.subarray(0, index + 1)); split.end(bytes.subarray(index + 1))
  assert.equal(await promised, utf)
  const stalled = await new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, [cli, "--stop-check", "--no-receipt-required"], { cwd: root, env, stdio: ["pipe", "pipe", "pipe"] })
    const errors = [], timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("CLI stdin timeout failed")) }, 15000)
    child.stderr.on("data", (c) => errors.push(c)); child.on("error", reject)
    child.on("close", (status) => { clearTimeout(timer); resolveRun({ status, stderr: Buffer.concat(errors).toString() }) })
  })
  assert.equal(stalled.status, 2, stalled.stderr); assert.match(stalled.stderr, /stdin timed out/)
  console.log("input: bounded UTF-8, timeout, MCP framing, batch and recovery passed")
} finally { rmSync(root, { recursive: true, force: true }) }
