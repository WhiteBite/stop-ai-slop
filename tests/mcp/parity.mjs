#!/usr/bin/env node
// Node↔Rust MCP parity: stub probes check cases.jsonl expectations; live mode diffs `scan.mjs --mcp` vs native `--mcp`.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../../", import.meta.url))
const corpusPath = fileURLToPath(new URL("./parity/cases.jsonl", import.meta.url))
const nodeProbe = fileURLToPath(new URL("../native-mcp/node-probe.mjs", import.meta.url))
const arg = (flag, fallback) => {
  const i = process.argv.indexOf(flag)
  return i === -1 ? fallback : process.argv[i + 1]
}
const has = (flag) => process.argv.includes(flag)
const exe = (base) => [base, `${base}.exe`].find((p) => existsSync(p))
const probePath = arg("--probe", exe(join(root, "target/debug/examples/mcp_protocol_probe")))
const nativePath = arg("--native", exe(join(root, "target/debug/stop-ai-slop")))
const runProbe = !has("--live-only") && probePath
const runLive = !has("--probe-only") && nativePath
if (!runProbe && !runLive) throw new Error("no engines available: build the probe example and/or the native binary, or pass --probe/--native")

const cases = readFileSync(corpusPath, "utf8").trim().split("\n").map(JSON.parse)
const produces = (c) => c.pairOnly === true || (c.expect !== null && c.expect !== undefined)
const sessions = []
for (const c of cases) {
  const send = typeof c.send === "string" ? c.send : c.send && c.send.raw !== undefined ? c.send.raw : JSON.stringify(c.send)
  if (c.reset || sessions.length === 0) sessions.push([])
  sessions.at(-1).push({ ...c, line: send })
}
// Generated edge cases: batch caps are identical in both transports.
const ping = { jsonrpc: "2.0", id: 1, method: "ping" }
const toolCall = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "slop_explain", arguments: { ruleId: "multi-line-comment" } } }
sessions.push([
  { name: "generated batch over 4096", line: JSON.stringify(Array(4097).fill(ping)), pairOnly: true },
  { name: "generated batch over 32 tool calls", line: JSON.stringify(Array(33).fill(toolCall)), pairOnly: true },
  { name: "generated batch at 32 tool calls", line: JSON.stringify(Array(32).fill(toolCall)), pairOnly: true, tool: true, liveText: true },
])

function run(command, args, input, options = {}) {
  const result = spawnSync(command, args, { input, encoding: "utf8", timeout: 120000, maxBuffer: 64 * 1024 * 1024, ...options })
  assert.equal(result.status, 0, `${command} ${args}: ${result.stderr || result.error?.message}`)
  return result.stdout.trim() === "" ? [] : result.stdout.trim().split("\n").map(JSON.parse)
}

function maskVersion(value) {
  if (Array.isArray(value)) return value.map(maskVersion)
  if (value && typeof value === "object") {
    const out = {}
    for (const [k, v] of Object.entries(value)) out[k] = (k === "serverInfo" || k === "io.modelcontextprotocol/serverInfo") && v && typeof v === "object" ? { ...v, version: "<version>" } : maskVersion(v)
    return out
  }
  return value
}
function maskToolText(value) {
  if (Array.isArray(value)) return value.map(maskToolText)
  if (value && typeof value === "object") {
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      out[k] = k === "content" && Array.isArray(v)
        ? v.map((item) => (item && item.type === "text" ? { ...item, text: "<text>" } : maskToolText(item)))
        : maskToolText(v)
    }
    return out
  }
  return value
}

let probeChecks = 0, liveChecks = 0
if (runProbe) {
  for (const session of sessions) {
    const input = session.map((c) => c.line).join("\n") + "\n"
    const node = run(process.execPath, [nodeProbe], input)
    const rust = run(probePath, [], input)
    assert.deepEqual(rust, node, "probe engines diverged")
    const expected = session.filter(produces)
    assert.equal(node.length, expected.length, `response count: ${session.map((c) => c.name).join(", ")}`)
    for (const [i, c] of expected.entries()) {
      if (c.pairOnly) continue
      assert.deepEqual(node[i], c.expect, `probe expectation failed: ${c.name}`)
      probeChecks++
    }
  }
}

if (runLive) {
  const dir = mkdtempSync(join(tmpdir(), "slop-mcp-parity-"))
  try {
    writeFileSync(join(dir, "slop.ts"), "const x = 1\n// alpha beta\n// gamma delta\nconst y = 2\ntry { fetchData() } catch (e) {}\n")
    for (const [name, config] of [
      ["badconfig", "rules:\n  multi-line-comment: bogus\n"],
      ["unknowncfg", "configVersion: 2\nunknownOption: true\n  nested: ignored\nmaxCommentLength: 5\n"],
    ]) {
      const sub = join(dir, name)
      mkdirSync(sub, { recursive: true })
      writeFileSync(join(sub, ".stop-ai-slop.yaml"), config)
      writeFileSync(join(sub, "slop.ts"), "const x = 1\n// alpha beta\n// gamma delta\nconst y = 2\n")
    }
    const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
    for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
    for (const session of sessions) {
      const input = session.map((c) => c.line).join("\n") + "\n"
      const node = run(process.execPath, [join(root, "skill/scripts/scan.mjs"), "--mcp"], input, { cwd: dir, env })
      const rust = run(nativePath, ["--mcp"], input, { cwd: dir, env })
      const responded = session.filter(produces)
      assert.equal(node.length, responded.length, `live response alignment: ${session.map((c) => c.name).join(", ")}`)
      assert.equal(rust.length, node.length, `live engines diverged in count: ${session.map((c) => c.name).join(", ")}`)
      for (const [i, c] of responded.entries()) {
        const maskText = c.tool === true && c.liveText !== true
        const a = maskVersion(maskText ? maskToolText(node[i]) : node[i])
        const b = maskVersion(maskText ? maskToolText(rust[i]) : rust[i])
        assert.deepEqual(b, a, `live engines diverged: ${c.name}`)
        if (!c.tool && !c.pairOnly && c.live !== false) {
          assert.deepEqual(a, maskVersion(c.expect), `live expectation failed: ${c.name}`)
        }
        liveChecks++
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
console.log(`mcp parity: ${cases.length} corpus cases, ${probeChecks} probe expectations, ${liveChecks} live comparisons`)
