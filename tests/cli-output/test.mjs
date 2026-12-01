import { spawn } from "node:child_process"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
const cli = resolve("skill/scripts/scan.mjs")
const dir = mkdtempSync(join(tmpdir(), "slop-output-"))
function slowRun(args, input = "") {
  return new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd: dir, stdio: ["pipe", "pipe", "pipe"] })
    const chunks = [], errors = []
    const timer = setTimeout(() => { child.kill(); reject(new Error(`timeout: ${args.join(" ")}`)) }, 30000)
    child.on("error", reject)
    child.stdout.pause()
    child.stdout.on("data", (chunk) => chunks.push(chunk))
    child.stderr.on("data", (chunk) => errors.push(chunk))
    child.on("close", (status) => { clearTimeout(timer); resolveRun({ status, stdout: Buffer.concat(chunks).toString(), stderr: Buffer.concat(errors).toString() }) })
    child.stdin.end(input)
    setTimeout(() => child.stdout.resume(), 200)
  })
}
try {
  mkdirSync(join(dir, "docs"))
  for (let i = 0; i < 160; i++) writeFileSync(join(dir, `docs/${String(i).padStart(3, "0")}.md`), "alpha beta gamma delta ".repeat(70))
  const sarif = await slowRun(["--prose", "--rhythm", "--strict", "--format", "sarif"])
  if (sarif.status !== 1) throw new Error(`SARIF exit ${sarif.status}: ${sarif.stderr}`)
  let report
  try { report = JSON.parse(sarif.stdout) } catch { throw new Error(`SARIF output truncated after ${Buffer.byteLength(sarif.stdout)} bytes`) }
  const results = report.runs[0].results
  const paths = new Set(results.map((r) => r.locations[0].physicalLocation.artifactLocation.uri))
  if (Buffer.byteLength(sarif.stdout) < 200000 || paths.size !== 160) throw new Error(`incomplete report: ${paths.size} paths, ${sarif.stdout.length} chars`)
  const json = await slowRun(["--prose", "--rhythm", "--format", "json"])
  if (json.status !== 0) throw new Error(`JSON exit ${json.status}: ${json.stderr}`)
  let diagnostics
  try { diagnostics = JSON.parse(json.stdout).diagnostics } catch { throw new Error(`JSON output truncated after ${Buffer.byteLength(json.stdout)} bytes`) }
  if (new Set(diagnostics.map((item) => item.location.path)).size !== 160) throw new Error("incomplete JSON diagnostics")
  const batch = Array.from({ length: 4000 }, (_, id) => ({ jsonrpc: "2.0", id, method: "ping" }))
  const mcp = await slowRun(["--mcp"], JSON.stringify(batch) + "\n")
  if (mcp.status !== 0) throw new Error(`MCP exit ${mcp.status}: ${mcp.stderr}`)
  let replies
  try { replies = JSON.parse(mcp.stdout) } catch { throw new Error(`MCP output truncated after ${Buffer.byteLength(mcp.stdout)} bytes`) }
  if (replies.length !== batch.length || replies.at(-1)?.id !== batch.length - 1) throw new Error(`incomplete MCP batch: ${replies.length}`)
  console.log("CLI output: large SARIF, JSON and MCP batch survive a slow pipe")
} finally { rmSync(dir, { recursive: true, force: true }) }
