#!/usr/bin/env node
// Preserve command status while surfacing bounded failure context in Actions annotations.
import { spawn } from "node:child_process"
const [command, ...args] = process.argv.slice(2)
if (!command) { console.error("usage: ci-annotate.mjs <command> [args...]"); process.exit(2) }
const child = spawn(command, args, { stdio: ["inherit", "pipe", "pipe"], windowsHide: true })
let tail = "", lines = "", context = 0, spawnError = null
const pending = { out: "", err: "" }
const collect = (chunk, stream, key) => {
  stream.write(chunk)
  const text = chunk.toString("utf8")
  tail = (tail + text).slice(-600)
  const pieces = (pending[key] + text).split(/\r?\n/); pending[key] = pieces.pop().slice(0, 400)
  for (const line of pieces) {
    if (/^(?:FAIL\b|error(?:\[|:)|test .+ \.\.\. FAILED\b|test result: FAILED\b|thread .*panicked|self-test:|AssertionError)/i.test(line)) context = 5
    if (context > 0) { lines = (lines + line.slice(0, 400) + "\n").slice(0, 1400); context-- }
  }
}
child.stdout.on("data", (chunk) => collect(chunk, process.stdout, "out"))
child.stderr.on("data", (chunk) => collect(chunk, process.stderr, "err"))
child.on("error", (error) => { spawnError = error; console.error(error.message) })
child.on("close", (code, signal) => {
  if (code === 0 && !signal && !spawnError) return
  const message = `${command} failed (${spawnError?.message ?? signal ?? code})\n${lines}\nLast output:\n${tail}`.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A")
  console.error(`::error::${message}`)
  process.exitCode = spawnError ? 2 : typeof code === "number" && code > 0 ? code : 1
})
