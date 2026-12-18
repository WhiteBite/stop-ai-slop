#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { agentHookPath } from "../../skill/scripts/src/ops/install.mjs"

if (process.platform === "win32") { console.log("native launcher: POSIX only; skipped"); process.exit(0) }
const root = fileURLToPath(new URL("../..", import.meta.url))
const scanner = join(root, "skill/scripts/scan.mjs"), launcher = join(root, "skill/scripts/pre-tool-native.sh")
const native = resolve(process.argv[2] ?? "target/debug/stop-ai-slop")
const dir = mkdtempSync(join(tmpdir(), "slop-native-launcher-")), workspace = join(dir, "space in project")
mkdirSync(workspace)
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", STOP_AI_SLOP_NO_BREAKER: "1", STOP_AI_SLOP_NATIVE_BIN: native, TMPDIR: dir }
const input = JSON.stringify({ tool_name: "Write", tool_input: { file_path: "a.ts", content: "// first\n// second\n" } })
function run(cmd, args, input, extra = {}) {
  const out = spawnSync(cmd, args, { cwd: workspace, input, encoding: "utf8", env: { ...env, ...extra }, timeout: 15000, maxBuffer: 8 * 1024 * 1024 })
  assert.equal(out.error, undefined, out.error?.message); assert.equal(out.signal, null)
  return { status: out.status, stdout: out.stdout, stderr: out.stderr }
}
const node = (value) => run(process.execPath, [scanner, "--pre-tool"], value)
try {
  assert.deepEqual(run("sh", [launcher], input), node(input), "native path")
  assert.deepEqual(run("sh", [launcher], input, { STOP_AI_SLOP_NATIVE_BIN: join(dir, "missing") }), node(input), "missing binary")
  const unrelated = run("sh", [launcher], input, { STOP_AI_SLOP_NATIVE_BIN: process.execPath })
  assert.equal(unrelated.status, 2); assert.match(unrelated.stderr, /native invalid frame/)
  writeFileSync(join(workspace, ".stop-ai-slop.yaml"), "ticketPattern: '(?:X)-[0-9]+'\n")
  assert.deepEqual(run("sh", [launcher], input), node(input), "unsupported config fallback")
  assert.deepEqual(run("sh", [launcher], "{broken"), node("{broken"), "malformed JSON fallback")
  const observer = join(dir, "observer.cjs"), nodeLog = join(dir, "node-calls.log")
  writeFileSync(observer, `if (process.argv[1]?.endsWith('/scan.mjs')) require('node:fs').appendFileSync(process.env.NODE_OBSERVER_LOG, 'invoked\\n')`)
  const observe = { NODE_OPTIONS: `--require=${observer}`, NODE_OBSERVER_LOG: nodeLog }
  assert.deepEqual(run("sh", [launcher], input, observe), node(input), "unsupported config must invoke Node scanner")
  assert.equal(readFileSync(nodeLog, "utf8").trim(), "invoked")
  rmSync(nodeLog); rmSync(join(workspace, ".stop-ai-slop.yaml"))
  assert.deepEqual(run("sh", [launcher], input, observe), node(input), "supported config uses native")
  assert.ok(!readdirSync(dir).includes("node-calls.log"), "supported event must not launch Node scanner")
  const uiInput = JSON.stringify({ tool_name: "Write", tool_input: { file_path: "App.tsx", content: "export default function App() { return <div /> }\n" } })
  assert.deepEqual(run("sh", [launcher], uiInput, observe), node(uiInput), "UI files delegate to Node")
  assert.equal(readFileSync(nodeLog, "utf8").trim(), "invoked")
  rmSync(nodeLog)
  writeFileSync(join(workspace, ".stop-ai-slop.yaml"), "ticketPattern: '(?:X)-[0-9]+'\n")
  const large = JSON.stringify({ tool_name: "Write", tool_input: { file_path: "a.ts", content: "x".repeat(250000) + "\n// first\n// second" } })
  assert.deepEqual(run("sh", [launcher], large), node(large), "large stdin replay")
  rmSync(join(workspace, ".stop-ai-slop.yaml"))
  const fake = join(dir, "crashing-native")
  writeFileSync(fake, '#!/bin/sh\nif [ "$1" = "--pre-tool-native-framed" ]; then echo stop-ai-slop-pre-tool-frame-v1; echo "partial output"; echo "partial error" >&2; fi\ncat >/dev/null\nexit 99\n', { mode: 0o755 })
  const crashed = run("sh", [launcher], input, { STOP_AI_SLOP_NATIVE_BIN: fake })
  assert.equal(crashed.status, 2); assert.match(crashed.stderr, /native invalid frame/); assert.equal(crashed.stdout, "")
  assert.ok(!readdirSync(dir).some((name) => name.startsWith("stop-ai-slop-hook.")), "payload files cleaned up")
  const noNodePath = join(dir, "no-node"); mkdirSync(noNodePath)
  for (const name of ["dirname"]) {
    const source = spawnSync("which", [name], { encoding: "utf8" }).stdout.trim()
    const { symlinkSync } = await import("node:fs")
    symlinkSync(source, join(noNodePath, name))
  }
  const fail = run("/bin/sh", [launcher], "", { PATH: noNodePath, STOP_AI_SLOP_NATIVE_BIN: "" })
  assert.equal(fail.status, 2); assert.match(fail.stderr, /neither Node nor a native binary/)
  // Without Node the launcher execs the native binary directly, which still blocks findings.
  const directNative = run("/bin/sh", [launcher], input, { PATH: noNodePath })
  assert.equal(directNative.status, 2); assert.match(directNative.stderr, /multi-line-comment/)
  const directUnsupported = run("/bin/sh", [launcher], "{broken", { PATH: noNodePath })
  assert.equal(directUnsupported.status, 2); assert.match(directUnsupported.stderr, /could not evaluate this payload/)
  // Exercise installation, recognition, idempotence and migration both ways.
  const install = (enabled) => run(process.execPath, [scanner, "--install-hooks", "--allow-local-paths"], "", { STOP_AI_SLOP_EXPERIMENTAL_NATIVE: enabled })
  assert.equal(install("1").status, 0)
  const codex = join(workspace, ".codex/hooks.json")
  let content = readFileSync(codex, "utf8")
  assert.ok(content.includes("pre-tool-native.sh"))
  const command = JSON.parse(content).hooks.PreToolUse[0].hooks[0].command
  assert.equal(agentHookPath(command), launcher)
  assert.deepEqual(run("sh", ["-c", command], input), node(input), "installed command")
  assert.ok(readFileSync(join(workspace, ".github/hooks/stop-ai-slop.json"), "utf8").includes("pre-tool-native.sh"))
  assert.equal(install("1").status, 0); assert.equal(readFileSync(codex, "utf8"), content)
  const copilot = join(workspace, ".github/hooks/stop-ai-slop.json")
  const copilotBefore = readFileSync(copilot, "utf8")
  assert.equal(install("0").status, 0)
  assert.equal(readFileSync(codex, "utf8"), content, "mode switch cannot infer ownership")
  assert.equal(readFileSync(copilot, "utf8"), copilotBefore)
  const removeTestEntry = (file, rootScoped, expected) => {
    const path = join(workspace, file), data = JSON.parse(readFileSync(path, "utf8"))
    const container = rootScoped ? data : data.hooks
    const before = container.PreToolUse.length
    container.PreToolUse = container.PreToolUse.filter((entry) => !entry.hooks?.some((hook) => hook.command === expected))
    assert.equal(container.PreToolUse.length, before - 1)
    writeFileSync(path, JSON.stringify(data))
  }
  const nativeCommand = `sh "${launcher}"`
  for (const [file, scoped] of [[".codex/hooks.json", false], [".devin/hooks.v1.json", true]]) removeTestEntry(file, scoped, nativeCommand)
  rmSync(copilot)
  assert.equal(install("0").status, 0)
  content = readFileSync(codex, "utf8"); assert.ok(content.includes("--pre-tool")); assert.ok(!content.includes("pre-tool-native.sh"))
  assert.ok(!readFileSync(copilot, "utf8").includes("pre-tool-native.sh"))
  assert.equal(install("1").status, 0); assert.equal(readFileSync(codex, "utf8"), content)
  const nodeCommand = `node "${scanner}" --pre-tool`
  for (const [file, scoped] of [[".codex/hooks.json", false], [".devin/hooks.v1.json", true]]) removeTestEntry(file, scoped, nodeCommand)
  rmSync(copilot)
  assert.equal(install("1").status, 0); assert.ok(readFileSync(codex, "utf8").includes("pre-tool-native.sh"))
  const fakeScripts = join(dir, "old/stop-ai-slop/skill/scripts"); mkdirSync(fakeScripts, { recursive: true })
  const fakeLauncher = join(fakeScripts, "pre-tool-native.sh"), fakeScanner = join(fakeScripts, "scan.mjs")
  const fakeSupervisor = join(fakeScripts, "pre-tool-supervisor.mjs")
  writeFileSync(fakeLauncher, ""); writeFileSync(fakeScanner, ""); writeFileSync(fakeSupervisor, "")
  const config = JSON.parse(readFileSync(codex, "utf8"))
  config.hooks.PreToolUse[0].hooks[0].command = `sh "${fakeLauncher}"`
  writeFileSync(codex, JSON.stringify(config))
  rmSync(fakeLauncher)
  let doctor = run(process.execPath, [scanner, "--doctor"], "")
  assert.match(doctor.stdout, /✗ codex:/); assert.ok(doctor.stdout.includes(fakeLauncher), "doctor detects missing launcher")
  writeFileSync(fakeLauncher, ""); rmSync(fakeSupervisor)
  doctor = run(process.execPath, [scanner, "--doctor"], "")
  assert.match(doctor.stdout, /✗ codex:/); assert.ok(doctor.stdout.includes(fakeSupervisor), "doctor detects missing supervisor")
  writeFileSync(fakeSupervisor, ""); rmSync(fakeScanner)
  doctor = run(process.execPath, [scanner, "--doctor"], "")
  assert.match(doctor.stdout, /✗ codex:/); assert.ok(doctor.stdout.includes(fakeScanner), "doctor detects missing fallback")
  console.log("native launcher: native, fallback, replay, fail-closed, install and explicit migration passed")
} finally { rmSync(dir, { recursive: true, force: true }) }
