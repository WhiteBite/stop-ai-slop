#!/usr/bin/env node
// Exercise complete stdio sessions in separate processes, not only handler stubs.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const root = mkdtempSync(join(tmpdir(), "slop-mcp-lifecycle-"))
const engines = [["node", process.execPath, [resolve("skill/scripts/scan.mjs"), "--mcp"]]]
if (process.argv[2]) engines.push(["native", resolve(process.argv[2]), ["--mcp"]])
const rpc = (id, method, params) => ({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) })
const notice = (params) => ({ jsonrpc: "2.0", method: "notifications/initialized", ...(params === undefined ? {} : { params }) })
const call = (id) => rpc(id, "tools/call", { name: "slop_baseline" })
const init = (id, version) => rpc(id, "initialize", { protocolVersion: version })
function run(engine, messages) {
  const [name, executable, args] = engine
  const result = spawnSync(executable, args, { cwd: root, input: messages.map(JSON.stringify).join("\n") + "\n", encoding: "utf8", timeout: 15000 })
  assert.equal(result.error, undefined, result.error?.message)
  assert.equal(result.status, 0, `${name}: ${result.stderr}`)
  return result.stdout.trim().split("\n").map(JSON.parse)
}
try {
  for (const engine of engines) {
    const [name] = engine
    const responses = run(engine, [
      notice(), call(1), rpc(2, "tools/list"), rpc(3, "ping"),
      init(4, ""), notice(), call(5), init(6, "2024-11-05"),
      call(7), notice([]), call(8), rpc(9, "notifications/initialized"), call(10),
      notice(), call(11), init(12, "2026-07-28"), call(13),
      [init(14, "2026-07-28"), call(15)], notice(), call(16),
    ])
    assert.equal(responses.length, 15, name)
    const byId = new Map(responses.flat().map((r) => [r.id, r]))
    for (const id of [1, 2, 5, 7, 8, 10]) assert.equal(byId.get(id).error.code, -32002, `${name}: ${id}`)
    assert.deepEqual(byId.get(3).result, {}, name)
    assert.equal(byId.get(4).error.code, -32602, name)
    assert.equal(byId.get(6).result.protocolVersion, "2024-11-05", name)
    assert.equal(byId.get(null).error.code, -32600, name) // notification sent as a request
    for (const id of [12, 14]) assert.equal(byId.get(id).error.code, -32002, name)
    for (const id of [11, 13, 15, 16]) {
      assert.equal(byId.get(id).result.resultType, undefined, `${name}: protocol must not change`)
      assert.equal(byId.get(id).result.content[0].type, "text", name)
    }
    const batch = run(engine, [[init(20, "2026-07-28"), notice(), call(21)], call(22), notice(), call(23)])
    assert.equal(batch.length, 3, name)
    assert.equal(batch[0][0].result.protocolVersion, "2026-07-28", name)
    assert.equal(batch[0][1].error.code, -32002, name)
    assert.equal(batch[1].error.code, -32002, name)
    assert.equal(batch[2].result.resultType, "complete", name)
    const fresh = run(engine, [call(30), init(31, "unsupported"), notice(), call(32)])
    assert.equal(fresh[0].error.code, -32002, name)
    assert.equal(fresh[1].result.protocolVersion, "2026-07-28", name)
    assert.equal(fresh[2].result.resultType, "complete", name)
    console.log(`${name} MCP lifecycle: pre-init, ready, malformed notifications, batch ordering, duplicate init and fresh session passed`)
  }
} finally { rmSync(root, { recursive: true, force: true }) }
