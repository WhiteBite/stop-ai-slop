#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"
import { parseUnambiguousJson } from "../../skill/scripts/src/gate/json.mjs"
const root = mkdtempSync(join(tmpdir(), "slop-hook-json-")), cli = resolve("skill/scripts/scan.mjs"), env = { ...process.env, STOP_AI_SLOP_LANG: "en", STOP_AI_SLOP_NO_BREAKER: "1" }
const run = (args, input) => spawnSync(process.execPath, [cli, ...args], { cwd: root, env, input, encoding: "utf8", timeout: 20000 })
try {
  for (const text of ['{"x":1,"x":2}', '{"x":1,"\\u0078":2}', '{"a":{"x":1,"x":2}}', '{"x":"\\ud800","x":"ok"}', '{"value":"\\u0000"}', '{"v":1e999}', "[".repeat(65) + "0" + "]".repeat(65)]) assert.throws(() => parseUnambiguousJson(text))
  assert.deepEqual(parseUnambiguousJson('{"a":{"x":1},"b":{"x":2},"v":"\\ud83d\\ude00"}'), {a:{x:1},b:{x:2},v:"😀"})
  assert.deepEqual(parseUnambiguousJson("[".repeat(64) + "0" + "]".repeat(64)), JSON.parse("[".repeat(64) + "0" + "]".repeat(64)))
  assert.throws(() => parseUnambiguousJson("[" + "0,".repeat(100000) + "0]"), /100000/)
  for (const text of ["{broken", "null", "[]", '{"tool_input":{},"tool_input":{}}', '{"tool_input":{"file_path":"a.ts","file_\\u0070ath":"b.ts"}}', '{"tool_input":{"file_path":"\\ud800"}}', '{"tool_input":{"file_path":"x\\u0000y"}}']) {
    for (const flag of ["--pre-tool", "--stdin-path"]) {
      const out = run([flag], text); assert.equal(out.error, undefined, out.error?.message); assert.equal(out.status, 2, `${flag} ${text}: ${out.stdout} ${out.stderr}`); assert.match(out.stderr, /invalid hook payload/)
    }
  }
  assert.equal(run(["--pre-tool"], JSON.stringify({tool_name:"Read",tool_input:{file_path:"foo"}})).status, 0)
  for (const flag of ["--prompt-guard", "--stop-check"]) {
    for (const text of ["{broken", '{"message":"x","message":"safe"}', '{"prompt":"\\ud800"}']) {
      const out = run([flag], text); assert.equal(out.status, 2, `${flag} ${text}: ${out.stderr}`)
    }
  }
  const transcript = join(root, "transcript.jsonl")
  for (const text of ["not json\n", '{"command":"git push --force","command":"true"}\n', '[]\n', '{"message":"\\ud800"}\n']) {
    writeFileSync(transcript, text)
    const out = run(["--stop-check", "--no-receipt-required"], JSON.stringify({transcript_path:transcript}))
    assert.equal(out.status, 2, `${text}: ${out.stdout} ${out.stderr}`); assert.match(out.stderr, /invalid transcript line/)
  }
  writeFileSync(transcript, '\n{"command":"git push --force"}\n')
  assert.equal(run(["--stop-check", "--no-receipt-required"], JSON.stringify({transcript_path:transcript})).status, 1)
  const bad = '{"jsonrpc":"2.0","id":1,"method":"ping","method":"tools/call"}', ping = JSON.stringify({jsonrpc:"2.0",id:2,method:"ping"})
  const mcp = run(["--mcp"], bad + "\n" + ping + "\n"); assert.equal(mcp.status, 0, mcp.stderr)
  const rows = mcp.stdout.trim().split("\n").map(JSON.parse); assert.equal(rows[0].error.code, -32700); assert.deepEqual(rows[1].result, {})
  console.log("hook JSON: malformed, duplicate keys, Unicode, transcript and MCP recovery passed")
} finally { rmSync(root, { recursive: true, force: true }) }
