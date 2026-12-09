#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

const cli = resolve("skill/scripts/scan.mjs")
const parent = mkdtempSync(join(tmpdir(), "slop-unowned-hooks-"))
const current = `node "${cli.replaceAll("\\", "/")}" --pre-tool`
const stale = 'node "/old/stop-ai-slop/skill/scripts/scan.mjs" --pre-tool'
const group = (command) => ({ matcher: "Write|Edit|MultiEdit|write_file|replace|apply_patch", hooks: [{ type: "command", command }] })
const cases = [
  [".codex/hooks.json", { hooks: { PreToolUse: [group(stale), group("foreign")] } }],
  [".codex/hooks.json", { hooks: { PreToolUse: [group(current), group(current)] }, team: true }],
  [".codex/hooks.json", { hooks: { PreToolUse: [{ ...group(stale), hooks: [...group(stale).hooks, { type: "command", command: "team" }] }] } }],
  [".codex/hooks.json", { hooks: { PreToolUse: "unrecognized" }, team: true }],
  [".devin/hooks.v1.json", { PreToolUse: [{ hooks: [{ type: "command", command: stale }] }] }],
  [".claude/settings.json", { hooks: { Stop: [{ hooks: [{ type: "command", command: stale.replace("--pre-tool", "--stop-check") }] }] } }],
]
const run = (root, env = {}) => spawnSync(process.execPath, [cli, "--install-hooks", "--epistemic", "--allow-local-paths"], { cwd: root, env: { ...process.env, ...env }, encoding: "utf8", timeout: 30000 })
try {
  for (const [index, [path, value]] of cases.entries()) {
    const root = join(parent, String(index)), target = join(root, path)
    mkdirSync(dirname(target), { recursive: true })
    const before = JSON.stringify(value, null, 4) + "\n"
    writeFileSync(target, before)
    const out = run(root)
    assert.equal(out.status, 0, out.stderr); assert.match(out.stdout, /пропущен/)
    assert.equal(readFileSync(target, "utf8"), before, `case ${index} modified an unowned hook`)
  }
  // Freeze warning: a recognized hook missing modes the current version writes must be called out.
  const freezeRoot = join(parent, "freeze")
  const freezeFile = join(freezeRoot, ".claude", "settings.json")
  mkdirSync(dirname(freezeFile), { recursive: true })
  const freezeDoc = { hooks: { Stop: [{ hooks: [{ type: "command", command: current.replace("--pre-tool", "--stop-check") }] }] } }
  const freezeBefore = JSON.stringify(freezeDoc, null, 4) + "\n"
  writeFileSync(freezeFile, freezeBefore)
  const freezeOut = run(freezeRoot)
  assert.equal(freezeOut.status, 0, freezeOut.stderr)
  assert.match(freezeOut.stdout, /\.claude\/settings\.json — пропущен.*--prompt-guard/s, freezeOut.stdout)
  assert.equal(readFileSync(freezeFile, "utf8"), freezeBefore, "freeze warning modified the file")
  const completeRoot = join(parent, "complete")
  const completeFile = join(completeRoot, ".claude", "settings.json")
  mkdirSync(dirname(completeFile), { recursive: true })
  const completeDoc = { hooks: {
    PreToolUse: [{ matcher: "Write|Edit|MultiEdit|write_file|replace|apply_patch", hooks: [{ type: "command", command: current }] }],
    Stop: [{ hooks: [{ type: "command", command: current.replace("--pre-tool", "--stop-check") }] }],
    UserPromptSubmit: [{ hooks: [{ type: "command", command: current.replace("--pre-tool", "--prompt-guard") }] }],
  } }
  writeFileSync(completeFile, JSON.stringify(completeDoc, null, 4) + "\n")
  const completeOut = run(completeRoot)
  assert.equal(completeOut.status, 0, completeOut.stderr)
  assert.match(completeOut.stdout, /\.claude\/settings\.json — пропущен \(неподтверждённое владение/, completeOut.stdout)
  assert.doesNotMatch(completeOut.stdout, /отсутствуют режимы/, completeOut.stdout)
  const root = join(parent, "append"), file = join(root, ".codex/hooks.json")
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [group("foreign")], Other: [] }, preserve: true }))
  let out = run(root); assert.equal(out.status, 0, out.stderr)
  const installed = readFileSync(file, "utf8"), config = JSON.parse(installed)
  assert.deepEqual(config.hooks.Other, []); assert.deepEqual(config.hooks.PreToolUse[0], group("foreign"))
  assert.equal(config.hooks.PreToolUse.length, 2)
  out = run(root, { STOP_AI_SLOP_EXPERIMENTAL_NATIVE: "1" }); assert.equal(out.status, 0, out.stderr)
  assert.equal(readFileSync(file, "utf8"), installed, "switching modes cannot infer ownership")
  console.log("hook install: recognized unowned entries preserved, incompatible shapes skipped and foreign entries retained")
} finally { rmSync(parent, { recursive: true, force: true }) }
