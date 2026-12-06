import { spawn } from "node:child_process"
import { accessSync, constants, statSync } from "node:fs"
import { fileURLToPath } from "node:url"

const modes = {
  "": ["--pre-tool", "--pre-tool-native-framed", "stop-ai-slop-pre-tool-frame-v1"],
  "--prompt-guard": ["--prompt-guard", "--prompt-guard-native-framed", "stop-ai-slop-prompt-guard-frame-v1"],
  "--stop-check": ["--stop-check", "--stop-check-native-framed", "stop-ai-slop-stop-guard-frame-v1"],
}
const mode = process.argv[2] ?? ""
const selected = modes[mode]
if (!selected || process.argv.length > 3) {
  process.stderr.write("slop-gate: unsupported launcher mode\n")
  process.exit(2)
}
const [nodeMode, nativeMode, header] = selected
const scanner = fileURLToPath(new URL("./scan.mjs", import.meta.url))
const maxInput = 4 * 1024 * 1024, maxOutput = 8 * 1024 * 1024, deadline = 10000
function fail(message) { process.stderr.write(`slop-gate: ${message}\n`); process.exitCode = 2 }
function readInput() {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0, finished = false
    const timer = setTimeout(() => finish(new Error("stdin timed out")), deadline)
    function finish(error, bytes) {
      if (finished) return
      finished = true; clearTimeout(timer)
      process.stdin.removeListener("data", onData); process.stdin.removeListener("end", onEnd); process.stdin.removeListener("error", onError)
      if (error) { process.stdin.pause(); process.stdin.destroy(); reject(error) } else resolve(bytes)
    }
    function onData(chunk) { size += chunk.length; if (size > maxInput) return finish(new Error("stdin exceeds 4 MiB")); chunks.push(chunk) }
    function onEnd() { finish(null, Buffer.concat(chunks, size)) }
    function onError(error) { finish(new Error(`stdin read failed: ${error.message}`)) }
    process.stdin.on("data", onData); process.stdin.on("end", onEnd); process.stdin.on("error", onError)
  })
}
let activeChild = null
for (const signal of ["SIGHUP", "SIGINT", "SIGTERM"]) process.on(signal, () => {
  if (activeChild) {
    try { if (process.platform !== "win32" && activeChild.pid) process.kill(-activeChild.pid, "SIGKILL"); else activeChild.kill("SIGKILL") } catch { /* best effort */ }
  }
  process.exit(2)
})
function run(command, args, input, native = false) {
  return new Promise((resolve) => {
    let child
    try { child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32", env: native ? { ...process.env, STOP_AI_SLOP_NATIVE_LAUNCHER_GROUP: "1" } : process.env }) }
    catch { resolve({ failed: "spawn" }); return }
    activeChild = child
    const out = [], err = []; let outSize = 0, errSize = 0, failure = null, finished = false
    function kill() {
      try { if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL"); else child.kill("SIGKILL") } catch { /* best effort */ }
    }
    const timer = setTimeout(() => { failure ??= "timeout"; kill(); finish(null, null) }, deadline)
    function finish(code, signal) {
      if (finished) return
      finished = true; clearTimeout(timer); activeChild = null
      // Reap lingering descendants even after the leader has exited.
      if (native && child.pid) kill()
      if (failure) { child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy() }
      resolve({ code, signal, failed: failure, started: Boolean(child.pid), stdout: Buffer.concat(out), stderr: Buffer.concat(err) })
    }
    function collect(chunk, chunks, stream) {
      if (stream === "out") outSize += chunk.length; else errSize += chunk.length
      if (outSize > maxOutput || errSize > maxOutput) { failure ??= "output limit"; kill(); finish(null, null); return }
      chunks.push(chunk)
    }
    child.stdout.on("data", (chunk) => collect(chunk, out, "out"))
    child.stderr.on("data", (chunk) => collect(chunk, err, "err"))
    child.stdin.on("error", () => {})
    child.on("error", () => { failure ??= "spawn" })
    child.on("close", finish)
    child.stdin.end(input)
  })
}
function validStatus(status) { return status === 0 || status === 2 || (nodeMode === "--stop-check" && status === 1) }
function publish(result) { process.stdout.write(result.stdout); process.stderr.write(result.stderr); process.exitCode = result.code }
let input
try { input = await readInput() } catch (error) { fail(error.message) }
if (input) {
  const native = process.env.STOP_AI_SLOP_NATIVE_BIN
  let executable = false
  try { if (native) { accessSync(native, constants.X_OK); executable = statSync(native).isFile() } } catch { /* fallback */ }
  let replay = true
  if (executable) {
    const result = await run(native, [nativeMode], input, true)
    const prefix = Buffer.from(`${header}\n`)
    if (result.failed === "spawn" && !result.started) {
      // No native process began, so replay cannot repeat its side effects.
    } else if (!result.failed && !result.signal && result.code === 75 && result.stdout.equals(prefix) && result.stderr.length === 0) {
      // The framed protocol reserves a clean 75 for delegation before state writes.
    } else if (!result.failed && !result.signal && validStatus(result.code) && result.stdout.subarray(0, prefix.length).equals(prefix)) {
      const payload = result.stdout.subarray(prefix.length)
      if (nodeMode !== "--pre-tool" || payload.length === 0) { publish({ ...result, stdout: payload }); replay = false }
      else { fail("native invalid frame"); replay = false }
    } else {
      // A started child might have changed state, even after a crash or bad frame.
      fail(`native ${result.failed ?? "invalid frame or exit"}`); replay = false
    }
  }
  if (replay) {
    const result = await run(process.execPath, [scanner, nodeMode], input)
    if (result.failed || result.signal || !validStatus(result.code)) fail("Node fallback failed")
    else publish(result)
  }
}
