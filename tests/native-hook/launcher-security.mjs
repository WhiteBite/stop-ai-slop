#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
if (process.platform === "win32") { console.log("native launcher security: POSIX only; skipped"); process.exit(0) }
const root = mkdtempSync(join(tmpdir(), "slop-launch-limit-")), launcher = resolve("skill/scripts/pre-tool-native.sh")
const payload = JSON.stringify({ tool_name: "Write", tool_input: { file_path: "a.ts", content: "// first\n// second\n" } })
function start(dir, executable, mode = []) {
  mkdirSync(dir, { recursive: true })
  const child = spawn("sh", [launcher, ...mode], { cwd: dir, env: { ...process.env, STOP_AI_SLOP_NATIVE_BIN: executable, STOP_AI_SLOP_STATE: join(dir, "state"), STOP_AI_SLOP_NO_BREAKER: "0", STOP_AI_SLOP_LANG: "en" }, stdio: "pipe" })
  let stdout = "", stderr = ""
  child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8")
  child.stdout.on("data", data => { stdout += data }); child.stderr.on("data", data => { stderr += data }); child.stdin.on("error", () => {})
  const result = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("launcher hung")) }, 16000)
    child.on("error", reject); child.on("close", (code, signal) => { clearTimeout(timer); resolve({ code, signal, stdout, stderr }) })
  })
  return { child, result }
}
try {
  const overflow = join(root, "overflow"), slow = join(root, "slow"), inputWait = join(root, "input-wait"), bigInput = join(root, "big-input")
  mkdirSync(overflow); mkdirSync(slow)
  const noisy = join(root, "noisy")
  // A fake child can have side effects before overflow/timeout; the supervisor must not replay.
  writeFileSync(noisy, '#!/bin/sh\ntouch "' + join(overflow, 'marker') + '"\nyes x | head -c 9000000\n', { mode: 0o755 })
  const sleeper = join(root, "sleeper"); writeFileSync(sleeper, '#!/bin/sh\ntouch "' + join(slow, 'marker') + '"\n(/bin/sleep 11; touch "' + join(slow, 'late-marker') + '") >/dev/null 2>&1 &\nsleep 30\n', { mode: 0o755 })
  const a = start(overflow, noisy); a.child.stdin.end(payload)
  const b = start(slow, sleeper); b.child.stdin.end(payload)
  const c = start(inputWait, sleeper); c.child.stdin.write("{")
  const d = start(bigInput, sleeper, ["--prompt-guard"]); d.child.stdin.end(Buffer.alloc(4 * 1024 * 1024 + 1, 120))
  const stderrDir = join(root, "stderr-overflow"), exactDir = join(root, "exact")
  const stderrNative = join(root, "stderr-native")
  writeFileSync(stderrNative, '#!/bin/sh\nyes x | head -c 9000000 >&2\n', { mode: 0o755 })
  const exactNative = join(root, "exact-native")
  writeFileSync(exactNative, '#!/bin/sh\ncat >/dev/null\nprintf "stop-ai-slop-pre-tool-frame-v1\\n"\n', { mode: 0o755 })
  const e = start(stderrDir, stderrNative); e.child.stdin.end(payload)
  const f = start(exactDir, exactNative); f.child.stdin.end(Buffer.alloc(4 * 1024 * 1024, 120))
  const [ra, rb, rc, rd, re, rf] = await Promise.all([a.result, b.result, c.result, d.result, e.result, f.result])
  for (const r of [ra, rb, rc, rd]) { assert.equal(r.code, 2); assert.equal(r.signal, null); assert.equal(r.stdout, "") }
  assert.match(ra.stderr, /native output limit/); assert.match(rb.stderr, /native timeout/)
  assert.match(rc.stderr, /stdin timed out/); assert.match(rd.stderr, /stdin exceeds 4 MiB/)
  assert.equal(re.code, 2); assert.equal(re.stdout, ""); assert.match(re.stderr, /native output limit/)
  assert.equal(rf.code, 0); assert.equal(rf.stdout, ""); assert.equal(rf.stderr, "")
  assert.ok(existsSync(join(overflow, "marker"))); assert.ok(existsSync(join(slow, "marker")))
  assert.ok(!existsSync(join(overflow, "state"))); assert.ok(!existsSync(join(slow, "state")))
  await new Promise(resolve => setTimeout(resolve, 1400))
  assert.ok(!existsSync(join(slow, "late-marker")), "timeout left a descendant running")
  console.log("native launcher: bounded input, deadlines, output limits and no unsafe replay passed")
} finally { rmSync(root, { recursive: true, force: true }) }
