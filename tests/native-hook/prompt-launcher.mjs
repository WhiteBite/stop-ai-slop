#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { cpSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

if (process.platform === "win32") { console.log("prompt launcher: POSIX only; skipped"); process.exit(0) }
const root = fileURLToPath(new URL("../..", import.meta.url)), native = resolve(process.argv[2] ?? "target/debug/stop-ai-slop")
const dir = realpathSync(mkdtempSync(join(tmpdir(), "slop-prompt-launcher-"))), project = join(dir, "project"), skill = join(dir, "copy with spaces", "stop-ai-slop", "skill")
mkdirSync(project); mkdirSync(join(dir, "copy with spaces", "stop-ai-slop"), { recursive: true }); cpSync(join(root, "skill"), skill, { recursive: true })
const scanner = join(skill, "scripts/scan.mjs"), launcher = join(skill, "scripts/pre-tool-native.sh")
const env = { ...process.env, STOP_AI_SLOP_NATIVE_BIN: native, STOP_AI_SLOP_NO_BREAKER: "1", STOP_AI_SLOP_LANG: "en", TMPDIR: dir }
function run(cmd, args, input = "", extra = {}) {
  const out = spawnSync(cmd, args, { cwd: project, input, encoding: "utf8", env: { ...env, ...extra }, timeout: 15000 })
  assert.equal(out.error, undefined, out.error?.message); assert.equal(out.signal, null)
  return { status: out.status, stdout: out.stdout, stderr: out.stderr }
}
const node = (input) => run(process.execPath, [scanner, "--prompt-guard"], input)
try {
  const input = JSON.stringify({ prompt: "This is better, isn't that right?" })
  assert.deepEqual(run("sh", [launcher, "--prompt-guard"], input), node(input), "native path")
  assert.deepEqual(run("sh", [launcher, "--prompt-guard"], input, { STOP_AI_SLOP_NATIVE_BIN: join(dir, "missing") }), node(input), "missing binary")
  assert.deepEqual(run("sh", [launcher, "--prompt-guard"], '{"prompt":false}'), node('{"prompt":false}'), "unsupported JSON")
  const malformed = '{"prompt":"isn\'t that right"'
  assert.deepEqual(run("sh", [launcher, "--prompt-guard"], malformed), node(malformed), "malformed JSON replay")
  const fake = join(dir, "old-native")
  writeFileSync(fake, '#!/bin/sh\nif [ "$1" = "--native-hook-protocol" ]; then echo stop-ai-slop-pre-tool-v1; exit 0; fi\nexit 0\n', { mode: 0o755 })
  const oldResult = run("sh", [launcher, "--prompt-guard"], input, { STOP_AI_SLOP_NATIVE_BIN: fake })
  assert.equal(oldResult.status, 2); assert.match(oldResult.stderr, /native invalid frame/)
  const log = join(dir, "node.log"), observer = join(dir, "observer.cjs")
  writeFileSync(observer, `if (process.argv[1]?.endsWith('/scan.mjs')) require('node:fs').appendFileSync(process.env.NODE_OBSERVER_LOG, 'invoked\\n')`)
  const observe = { NODE_OPTIONS: `--require=${observer}`, NODE_OBSERVER_LOG: log }
  assert.deepEqual(run("sh", [launcher, "--prompt-guard"], input, observe), node(input))
  assert.ok(!readdirSync(dir).includes("node.log"), "supported prompt must not start Node scanner")
  assert.deepEqual(run("sh", [launcher, "--prompt-guard"], malformed, observe), node(malformed))
  assert.equal(readFileSync(log, "utf8").trim(), "invoked")
  const noNode = join(dir, "no-node"); mkdirSync(noNode)
  const dirname = spawnSync("which", ["dirname"], { encoding: "utf8" }).stdout.trim(); symlinkSync(dirname, join(noNode, "dirname"))
  const unavailable = run("/bin/sh", [launcher, "--prompt-guard"], "", { PATH: noNode, STOP_AI_SLOP_NATIVE_BIN: "" })
  assert.equal(unavailable.status, 2); assert.match(unavailable.stderr, /fallback unavailable/)
  const install = (enabled) => run(process.execPath, [scanner, "--install-hooks", "--epistemic"], "", { STOP_AI_SLOP_EXPERIMENTAL_NATIVE: enabled })
  const claudePath = join(project, ".claude/settings.json")
  mkdirSync(join(project, ".claude"))
  writeFileSync(claudePath, JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: "other-prompt-guard" }] }] } }))
  assert.equal(install("1").status, 0)
  let config = JSON.parse(readFileSync(claudePath, "utf8"))
  const commands = (key) => config.hooks[key].flatMap((entry) => entry.hooks.map((h) => h.command))
  const prompt = commands("UserPromptSubmit").find((c) => c.includes("pre-tool-native.sh"))
  assert.ok(prompt?.endsWith("--prompt-guard")); assert.ok(commands("UserPromptSubmit").includes("other-prompt-guard"))
  assert.ok(commands("Stop").some((c) => c.endsWith("--stop-check") && c.includes("pre-tool-native.sh")))
  assert.deepEqual(run("sh", ["-c", prompt], input), node(input), "installed command")
  assert.equal(run(process.execPath, [scanner, "--doctor"]).status, 0)
  const snapshot = readFileSync(claudePath, "utf8"); assert.equal(install("1").status, 0); assert.equal(readFileSync(claudePath, "utf8"), snapshot)
  assert.equal(install("0").status, 0); assert.equal(readFileSync(claudePath, "utf8"), snapshot)
  const removeTestEntries = (prefix) => {
    const data = JSON.parse(readFileSync(claudePath, "utf8"))
    for (const event of ["Stop", "UserPromptSubmit"]) {
      const expected = prefix + (event === "Stop" ? "--stop-check" : "--prompt-guard")
      const previous = data.hooks[event].length
      data.hooks[event] = data.hooks[event].filter((entry) => !entry.hooks?.some((hook) => hook.command === expected))
      assert.equal(data.hooks[event].length, previous - 1)
    }
    writeFileSync(claudePath, JSON.stringify(data))
  }
  removeTestEntries(`sh "${launcher}" `)
  assert.equal(install("0").status, 0); config = JSON.parse(readFileSync(claudePath, "utf8"))
  assert.ok(commands("UserPromptSubmit").some((c) => c.startsWith("node ") && c.endsWith("--prompt-guard")))
  assert.ok(commands("UserPromptSubmit").includes("other-prompt-guard"))
  const nodeSnapshot = readFileSync(claudePath, "utf8")
  assert.equal(install("1").status, 0); assert.equal(readFileSync(claudePath, "utf8"), nodeSnapshot)
  removeTestEntries(`node "${scanner}" `)
  assert.equal(install("1").status, 0); assert.ok(readFileSync(claudePath, "utf8").includes("pre-tool-native.sh"))
  assert.ok(!readdirSync(dir).some((name) => name.startsWith("stop-ai-slop-hook.")))
  console.log("prompt launcher: native, fallback, protocol, copied skill, install and explicit migration passed")
} finally { rmSync(dir, { recursive: true, force: true }) }
