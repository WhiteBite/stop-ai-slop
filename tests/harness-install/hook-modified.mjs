#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

const cli = resolve("skill/scripts/scan.mjs")
const temp = mkdtempSync(join(tmpdir(), "slop-modified-hooks-"))
const matcher = "Write|Edit|MultiEdit|write_file|replace|apply_patch"
const command = (mode) => `node "${cli.replaceAll("\\", "/")}" ${mode}`
const leaf = (mode, extras = {}) => ({ type: "command", command: command(mode), ...extras })
const cases = [
  { path: ".codex/hooks.json", data: { hooks: { PreToolUse: [{ matcher: "Write", hooks: [leaf("--pre-tool")] }] } } },
  { path: ".codex/hooks.json", data: { hooks: { PreToolUse: [{ matcher: "Write", hooks: [{ type: "command", command: 'node "/old/stop-ai-slop/skill/scripts/scan.mjs" --pre-tool' }] }] } } },
  { path: ".codex/hooks.json", data: { hooks: { PreToolUse: [{ matcher, timeout: 10, hooks: [leaf("--pre-tool")] }] } } },
  { path: ".codex/hooks.json", data: { hooks: { PreToolUse: [{ matcher, hooks: [leaf("--pre-tool", { timeout: 10 }), { type: "command", command: "other-tool" }] }] } } },
  { path: ".codex/hooks.json", data: { hooks: { AfterToolUse: [{ matcher, hooks: [leaf("--pre-tool")] }] } } },
  { path: ".codex/hooks.json", data: { hooks: { PreToolUse: [{ type: "command", command: command("--pre-tool") }] } } },
  { path: ".devin/hooks.v1.json", data: { PreToolUse: [{ matcher: "custom", hooks: [leaf("--pre-tool")] }] } },
  { path: ".devin/hooks.v1.json", data: { PreToolUse: [{ hooks: [leaf("--pre-tool", { timeout: 12 })] }] } },
  { path: ".claude/settings.json", data: { hooks: { Stop: [{ hooks: [leaf("--stop-check", { timeout: 12 })] }] } } },
  { path: ".claude/settings.json", data: { hooks: { Stop: [{ hooks: [leaf("--prompt-guard")] }] } } },
  { path: ".claude/settings.json", data: { hooks: { UserPromptSubmit: [{ extra: true, hooks: [leaf("--prompt-guard")] }] } } },
]
try {
  for (const [index, test] of cases.entries()) {
    const dir = join(temp, String(index)), file = join(dir, test.path)
    mkdirSync(dirname(file), { recursive: true })
    const before = JSON.stringify(test.data, null, 2) + "\n"
    writeFileSync(file, before)
    const out = spawnSync(process.execPath, [cli, "--install-hooks", "--epistemic", "--allow-local-paths"], { cwd: dir, encoding: "utf8", timeout: 30000 })
    assert.equal(out.error, undefined, out.error?.message)
    assert.equal(out.status, 0, out.stderr)
    assert.equal(readFileSync(file, "utf8"), before, `${test.path}: case ${index} changed`)
    assert.ok(out.stdout.split("\n").some((line) => line.includes(test.path) && line.includes("пропущен")), `${test.path}: case ${index} not reported`)
  }
  console.log(`hook install: ${cases.length} modified matchers, fields, events and modes preserved`)
} finally { rmSync(temp, { recursive: true, force: true }) }
