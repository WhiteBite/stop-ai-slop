import { spawn } from "node:child_process"

const MAX_OUTPUT = 4 * 1024 * 1024
const CLEANUP_WAIT_MS = 2000

// Commands are trusted; process groups are best-effort cleanup, not a sandbox.
export function runMutationCommand(command, cwd, timeoutMs) {
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(command, { cwd, shell: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] })
    } catch (error) {
      reject(new Error(`slop-gate: --mutate test command could not run: ${error.message}`))
      return
    }
    let exited = false
    let done = false
    let failure = null
    let cleanupTimer = null
    let timer = null
    function finish(error, code) {
      if (done) return
      done = true
      clearTimeout(timer)
      clearTimeout(cleanupTimer)
      process.removeListener("SIGINT", onInterrupt)
      process.removeListener("SIGTERM", onTerminate)
      if (error) child.unref()
      if (error) reject(error)
      else resolve(code)
    }
    function abort(message) {
      if (done || failure) return
      failure = new Error(`slop-gate: --mutate test command ${message}`)
      if (!exited && child.pid !== undefined) {
        try {
          if (process.platform === "win32") child.kill("SIGKILL")
          else process.kill(-child.pid, "SIGKILL")
        } catch {
          // The process may have exited between the state check and the signal.
          try { child.kill("SIGKILL") } catch {}
        }
      }
      child.stdout?.destroy()
      child.stderr?.destroy()
      if (exited || child.pid === undefined) finish(failure)
      else cleanupTimer = setTimeout(() => finish(failure), CLEANUP_WAIT_MS)
    }
    const onInterrupt = () => abort("interrupted by SIGINT")
    const onTerminate = () => abort("interrupted by SIGTERM")
    process.on("SIGINT", onInterrupt)
    process.on("SIGTERM", onTerminate)
    function watch(stream) {
      let count = 0
      stream.on("data", (chunk) => {
        count += chunk.length
        if (count > MAX_OUTPUT) abort("output limit exceeded")
      })
      stream.on("error", (error) => abort(`output read failed: ${error.message}`))
    }
    watch(child.stdout)
    watch(child.stderr)
    child.on("error", (error) => abort(`could not run: ${error.message}`))
    child.on("exit", () => {
      exited = true
      if (failure) finish(failure)
    })
    child.on("close", (code, signal) => {
      if (failure) finish(failure)
      else if (signal !== null || typeof code !== "number") finish(new Error(`slop-gate: --mutate test shell terminated without an exit status${signal ? ` (${signal})` : ""}`))
      else finish(null, code)
    })
    timer = setTimeout(() => abort("timed out"), timeoutMs)
  })
}
