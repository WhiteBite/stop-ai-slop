#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
if (process.platform !== "linux") { console.log("native metadata security: Linux test skipped"); process.exit(0) }
const root = mkdtempSync(join(tmpdir(), "slop-native-meta-")), cli = resolve(process.argv[2] ?? "target/release/stop-ai-slop")
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
function run(dir, args, input) { const r = spawnSync(cli, args, { cwd: dir, env, input, encoding: "utf8", timeout: 10000 }); assert.equal(r.error, undefined, r.error?.message); assert.equal(r.signal, null); return r }
function mcp(dir, tool) {
  const request = [ { jsonrpc: "2.0", id: 99, method: "initialize", params: { protocolVersion: "2025-11-25" } }, { jsonrpc: "2.0", method: "notifications/initialized" }, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: {} } } ].map(JSON.stringify).join("\n") + "\n"
  const r = run(dir, ["--mcp"], request); assert.equal(r.status, 0, r.stderr); return r.stdout.trim().split("\n").map(JSON.parse).find((reply) => reply.id === 1).result
}
try {
  for (const name of [".stop-ai-slop.yaml", ".gitattributes", "stop-ai-slop.baseline.txt"]) for (const kind of ["fifo", "symlink", "hardlink", "directory", "oversize", "invalid", "nul"]) {
    const dir = join(root, `${name.replaceAll(".", "_")}-${kind}`); mkdirSync(dir); writeFileSync(join(dir, "a.ts"), "const x = 1\n")
    const target = join(dir, name), foreign = join(root, `foreign-${name}-${kind}`); writeFileSync(foreign, "foreign\n")
    if (kind === "fifo") assert.equal(spawnSync("mkfifo", [target]).status, 0)
    if (kind === "symlink") symlinkSync(foreign, target)
    if (kind === "hardlink") linkSync(foreign, target)
    if (kind === "directory") mkdirSync(target)
    if (kind === "oversize") writeFileSync(target, Buffer.alloc(4 * 1024 * 1024 + 1, 120))
    if (kind === "invalid") writeFileSync(target, Buffer.from([0xff]))
    if (kind === "nul") writeFileSync(target, Buffer.from([0]))
    const before = ["fifo", "directory"].includes(kind) ? null : readFileSync(target)
    const result = run(dir, ["scan"]); assert.equal(result.status, 2, `${name}/${kind}: ${result.stderr}`)
    assert.equal(mcp(dir, "slop_scan").isError, true, `${name}/${kind}`)
    if (name === "stop-ai-slop.baseline.txt") assert.equal(mcp(dir, "slop_baseline").isError, true, `${name}/${kind} baseline tool`)
    assert.equal(readFileSync(foreign, "utf8"), "foreign\n"); if (before) assert.deepEqual(readFileSync(target), before)
  }
  for (const value of ["x".repeat(513) + " linguist-generated\n", "*.ts linguist-generated\n".repeat(1025)]) {
    const dir = join(root, `attr-${value.length}`); mkdirSync(dir); writeFileSync(join(dir, "a.ts"), "const x=1\n"); writeFileSync(join(dir, ".gitattributes"), value)
    assert.equal(run(dir, ["scan"]).status, 2); assert.equal(mcp(dir, "slop_scan").isError, true)
  }
  console.log("native metadata: bounded CLI/MCP config, baseline and attributes fail closed")
} finally { rmSync(root, { recursive: true, force: true }) }
