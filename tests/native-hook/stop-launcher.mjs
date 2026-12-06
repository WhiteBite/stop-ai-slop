#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { cpSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
if (process.platform === "win32") { console.log("stop launcher: POSIX only; skipped"); process.exit(0) }
const root = fileURLToPath(new URL("../..", import.meta.url)), native = resolve(process.argv[2] ?? "target/debug/stop-ai-slop")
const dir = realpathSync(mkdtempSync(join(tmpdir(), "slop-stop-launcher-"))), project = join(dir, "project"), skill = join(dir, "copy with spaces", "stop-ai-slop", "skill")
mkdirSync(project); mkdirSync(join(dir, "copy with spaces", "stop-ai-slop"), { recursive: true }); cpSync(join(root, "skill"), skill, { recursive: true })
const scanner = join(skill, "scripts/scan.mjs"), launcher = join(skill, "scripts/pre-tool-native.sh")
const env = { ...process.env, STOP_AI_SLOP_NATIVE_BIN: native, STOP_AI_SLOP_LANG: "en", TMPDIR: dir }
function run(cmd, args, input = "", extra = {}) {
  const out = spawnSync(cmd, args, { cwd: project, input, encoding: "utf8", env: { ...env, ...extra }, timeout: 15000 })
  assert.equal(out.error, undefined, out.error?.message); assert.equal(out.signal, null)
  return { status: out.status, stdout: out.stdout, stderr: out.stderr }
}
const node = (input) => run(process.execPath, [scanner, "--stop-check"], input)
try {
  const safe = JSON.stringify({ message: "Great catch!" }), blocked = JSON.stringify({ commands: ["git commit --no-verify"] })
  const claim = JSON.stringify({ message: "all tests pass" })
  assert.deepEqual(run("sh", [launcher, "--stop-check"], safe), node(safe))
  assert.deepEqual(run("sh", [launcher, "--stop-check"], blocked), node(blocked)); assert.equal(node(blocked).status, 1)
  assert.deepEqual(run("sh", [launcher, "--stop-check"], claim), node(claim)); assert.equal(node(claim).status, 1)
  assert.deepEqual(run("sh", [launcher, "--stop-check"], safe, { STOP_AI_SLOP_NATIVE_BIN: join(dir, "missing") }), node(safe))
  const old = join(dir, "old-native")
  writeFileSync(old, '#!/bin/sh\nif [ "$1" = "--native-prompt-protocol" ]; then echo stop-ai-slop-prompt-guard-v1; exit 0; fi\nexit 0\n', { mode: 0o755 })
  const oldResult = run("sh", [launcher, "--stop-check"], safe, { STOP_AI_SLOP_NATIVE_BIN: old })
  assert.equal(oldResult.status, 2); assert.match(oldResult.stderr, /native invalid frame/)
  const log = join(dir, "node.log"), observer = join(dir, "observer.cjs")
  writeFileSync(observer, `if (process.argv[1]?.endsWith('/scan.mjs')) require('node:fs').appendFileSync(process.env.NODE_OBSERVER_LOG, 'invoked\\n')`)
  const observe = { NODE_OPTIONS: `--require=${observer}`, NODE_OBSERVER_LOG: log }
  assert.deepEqual(run("sh", [launcher, "--stop-check"], blocked, observe), node(blocked))
  assert.ok(!readdirSync(dir).includes("node.log"), "supported event must not start Node scanner")
  assert.deepEqual(run("sh", [launcher, "--stop-check"], claim, observe), node(claim))
  assert.equal(readFileSync(log, "utf8").trim(), "invoked")
  rmSync(log)
  const verifyCmd = `"${process.execPath}" -e "console.log('passed')"`
  assert.equal(run(process.execPath, [scanner, "--verify", "--cmd", verifyCmd]).status, 0)
  assert.deepEqual(run("sh", [launcher, "--stop-check"], claim, observe), node(claim))
  assert.ok(!readdirSync(dir).includes("node.log"), "valid receipt should avoid Node")
  const claimAndTamper = JSON.stringify({ message: "all tests pass", commands: ["git commit --no-verify"] })
  assert.deepEqual(run("sh", [launcher, "--stop-check"], claimAndTamper, observe), node(claimAndTamper))
  assert.ok(!readdirSync(dir).includes("node.log"))
  const withWarning = JSON.stringify({ message: "Great catch! all tests pass" })
  assert.deepEqual(run("sh", [launcher, "--stop-check"], withWarning, observe), node(withWarning))
  assert.ok(!readdirSync(dir).includes("node.log"))
  const transcript = join(project, ".stop-ai-slop", "transcript.jsonl")
  writeFileSync(transcript, JSON.stringify({ role: "assistant", content: "all tests pass" }) + "\n" + JSON.stringify({ tool_name: "Bash", tool_input: { command: "git push -f" } }) + "\n")
  const transcriptPayload = JSON.stringify({ transcript_path: transcript })
  assert.deepEqual(run("sh", [launcher, "--stop-check"], transcriptPayload, observe), node(transcriptPayload))
  assert.ok(!readdirSync(dir).includes("node.log"), "supported transcript must not start Node scanner")
  writeFileSync(transcript, "{bad\n")
  assert.deepEqual(run("sh", [launcher, "--stop-check"], transcriptPayload, observe), node(transcriptPayload))
  assert.equal(readFileSync(log, "utf8").trim(), "invoked", "malformed transcript must replay to Node")
  rmSync(log)
  writeFileSync(join(project, "big.bin"), Buffer.alloc(4 * 1024 * 1024 + 1))
  assert.deepEqual(run("sh", [launcher, "--stop-check"], claim, observe), node(claim))
  assert.equal(readFileSync(log, "utf8").trim(), "invoked", "large files must replay to Node")
  rmSync(join(project, "big.bin")); rmSync(log)
  writeFileSync(join(project, "changed.txt"), "invalidates receipt")
  assert.deepEqual(run("sh", [launcher, "--stop-check"], claim, observe), node(claim))
  assert.equal(readFileSync(log, "utf8").trim(), "invoked", "stale receipt must replay to Node")
  rmSync(join(project, "changed.txt"))
  const noNode = join(dir, "no-node"); mkdirSync(noNode)
  const dirname = spawnSync("which", ["dirname"], { encoding: "utf8" }).stdout.trim(); symlinkSync(dirname, join(noNode, "dirname"))
  const unavailable = run("/bin/sh", [launcher, "--stop-check"], "", { PATH: noNode, STOP_AI_SLOP_NATIVE_BIN: "" })
  assert.equal(unavailable.status, 2); assert.match(unavailable.stderr, /fallback unavailable/)
  const install = (enabled) => run(process.execPath, [scanner, "--install-hooks", "--epistemic"], "", { STOP_AI_SLOP_EXPERIMENTAL_NATIVE: enabled })
  const settings = join(project, ".claude/settings.json")
  mkdirSync(join(project, ".claude"))
  writeFileSync(settings, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "other-stop-hook" }] }] } }))
  assert.equal(install("1").status, 0)
  let config = JSON.parse(readFileSync(settings, "utf8"))
  const commands = () => config.hooks.Stop.flatMap((entry) => entry.hooks.map((hook) => hook.command))
  let stop = commands().find((c) => c.includes("pre-tool-native.sh"))
  assert.ok(stop?.endsWith("--stop-check")); assert.ok(commands().includes("other-stop-hook"))
  assert.deepEqual(run("sh", ["-c", stop], blocked), node(blocked)); assert.deepEqual(run("sh", ["-c", stop], claim), node(claim))
  assert.equal(run(process.execPath, [scanner, "--doctor"]).status, 0)
  const snapshot = readFileSync(settings, "utf8"); assert.equal(install("1").status, 0); assert.equal(readFileSync(settings, "utf8"), snapshot)
  assert.equal(install("0").status, 0); assert.equal(readFileSync(settings, "utf8"), snapshot)
  const removeTestEntries = (prefix) => {
    const data = JSON.parse(readFileSync(settings, "utf8"))
    for (const event of ["Stop", "UserPromptSubmit"]) {
      const expected = prefix + (event === "Stop" ? "--stop-check" : "--prompt-guard")
      const previous = data.hooks[event].length
      data.hooks[event] = data.hooks[event].filter((entry) => !entry.hooks?.some((hook) => hook.command === expected))
      assert.equal(data.hooks[event].length, previous - 1)
    }
    writeFileSync(settings, JSON.stringify(data))
  }
  removeTestEntries(`sh "${launcher}" `)
  assert.equal(install("0").status, 0); config = JSON.parse(readFileSync(settings, "utf8"))
  stop = commands().find((c) => c.startsWith("node ") && c.endsWith("--stop-check"))
  assert.ok(stop); assert.ok(commands().includes("other-stop-hook"))
  const nodeSnapshot = readFileSync(settings, "utf8")
  assert.equal(install("1").status, 0); assert.equal(readFileSync(settings, "utf8"), nodeSnapshot)
  removeTestEntries(`node "${scanner}" `)
  assert.equal(install("1").status, 0); assert.ok(readFileSync(settings, "utf8").includes("pre-tool-native.sh"))
  assert.ok(!readdirSync(dir).some((name) => name.startsWith("stop-ai-slop-hook.")))
  console.log("stop launcher: native transcript/receipt without Node scanner, replay, installation and explicit migration passed")
} finally { rmSync(dir, { recursive: true, force: true }) }
