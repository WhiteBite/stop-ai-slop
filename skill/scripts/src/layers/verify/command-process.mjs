import { spawn } from "node:child_process"
import { join } from "node:path"

const CLEANUP_WAIT_MS = 2000

// Commands are trusted; process groups are best-effort cleanup, not a sandbox.
export function runCommand(command, cwd, { timeoutMs, maxOutputBytes, captureOutput, label }) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 1200000 ||
      !Number.isInteger(maxOutputBytes) || maxOutputBytes < 1 || maxOutputBytes > 8 * 1024 * 1024 ||
      typeof captureOutput !== "boolean" || typeof label !== "string" || label === "") {
    throw new Error("invalid command supervisor limits")
  }
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(command, { cwd, shell: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] })
    } catch (error) {
      reject(new Error(`slop-gate: ${label} command could not run: ${error.message}`))
      return
    }
    let exited = false
    let done = false
    let failure = null
    let cleanupTimer = null
    let timer = null
    let cleanupInProgress = false
    function finish(error, result) {
      if (done) return
      done = true
      clearTimeout(timer)
      clearTimeout(cleanupTimer)
      process.removeListener("SIGINT", onInterrupt)
      process.removeListener("SIGTERM", onTerminate)
      if (error) child.unref()
      if (error) reject(error)
      else resolve(result)
    }
    function killGroup() {
      if (child.pid === undefined) return
      try {
        if (process.platform !== "win32") process.kill(-child.pid, "SIGKILL")
        else if (!exited) child.kill("SIGKILL")
      } catch {
        // The process or group may have exited between the check and the signal.
        if (!exited) try { child.kill("SIGKILL") } catch {}
      }
    }
    function abort(message) {
      if (done || failure) return
      failure = new Error(`slop-gate: ${label} command ${message}`)
      if (process.platform === "win32" && child.pid !== undefined && !exited) {
        cleanupInProgress = true
        const systemRoot = process.env.SystemRoot || process.env.SYSTEMROOT
        const executable = systemRoot ? join(systemRoot, "System32", "taskkill.exe") : "taskkill.exe"
        const killer = spawn(executable, ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true })
        let cleanupError = null
        killer.on("error", (error) => { cleanupError = error.message })
        killer.on("close", (code) => {
          cleanupInProgress = false
          if (cleanupError || code !== 0) {
            failure.message += `; process tree cleanup failed (${cleanupError || `exit ${code}`})`
            killGroup()
          }
          finish(failure)
        })
        cleanupTimer = setTimeout(() => {
          failure.message += "; process tree cleanup timed out"
          try { killer.kill() } catch {}
          killGroup()
          finish(failure)
        }, CLEANUP_WAIT_MS)
      } else {
        killGroup()
        if (exited || child.pid === undefined) finish(failure)
        else cleanupTimer = setTimeout(() => finish(failure), CLEANUP_WAIT_MS)
      }
      child.stdout?.destroy()
      child.stderr?.destroy()
    }
    const onInterrupt = () => abort("interrupted by SIGINT")
    const onTerminate = () => abort("interrupted by SIGTERM")
    process.on("SIGINT", onInterrupt)
    process.on("SIGTERM", onTerminate)
    function watch(stream) {
      const state = { count: 0, chunks: [] }
      stream.on("data", (chunk) => {
        state.count += chunk.length
        if (state.count > maxOutputBytes) abort("output limit exceeded")
        else if (captureOutput) state.chunks.push(chunk)
      })
      stream.on("error", (error) => abort(`output read failed: ${error.message}`))
      return state
    }
    const stdout = watch(child.stdout)
    const stderr = watch(child.stderr)
    child.on("error", (error) => abort(`could not run: ${error.message}`))
    child.on("exit", () => {
      exited = true
      if (failure && !cleanupInProgress) finish(failure)
    })
    child.on("close", (code, signal) => {
      // The shell can exit successfully after descendants close the captured pipes.
      if (!failure && process.platform !== "win32") killGroup()
      if (failure && !cleanupInProgress) finish(failure)
      else if (failure) return
      else if (signal !== null || typeof code !== "number") finish(new Error(`slop-gate: ${label} shell terminated without an exit status${signal ? ` (${signal})` : ""}`))
      else finish(null, { exitCode: code, stdout: Buffer.concat(stdout.chunks).toString("utf8"), stderr: Buffer.concat(stderr.chunks).toString("utf8") })
    })
    timer = setTimeout(() => abort("timed out"), timeoutMs)
  })
}
