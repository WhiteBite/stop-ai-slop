import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
const cli = resolve("skill/scripts/scan.mjs")
const dir = mkdtempSync(join(tmpdir(), "slop-copilot-conflict-"))
const path = join(dir, ".github/hooks/stop-ai-slop.json")
const legacy = 'node "/old/stop-ai-slop/skill/scripts/scan.mjs" --pre-tool'
const own = { type: "command", command: legacy, timeoutSec: 30 }
const template = (entry) => ({ version: 1, hooks: { PreToolUse: [entry] } })
function run() {
  const r = spawnSync(process.execPath, [cli, "--install-hooks", "--allow-local-paths"], { cwd: dir, encoding: "utf8" })
  if (r.error || r.status !== 0) throw new Error(`install failed: ${r.stderr || r.stdout || r.error}`)
  return r.stdout
}
try {
  mkdirSync(join(dir, ".github/hooks"), { recursive: true })
  for (const value of [
    "{ malformed",
    JSON.stringify(template({ type: "command", command: "foreign --pre-tool", timeoutSec: 30 })),
    JSON.stringify({ version: 1, hooks: { PreToolUse: [own, { type: "command", command: "foreign", timeoutSec: 30 }] } }),
    JSON.stringify(template({ ...own, timeoutSec: 42 })),
    JSON.stringify(template({ ...own, extra: "custom" })),
    JSON.stringify({ ...template(own), custom: true }),
    JSON.stringify({ version: 2, hooks: { PreToolUse: [own] } }),
    JSON.stringify({ version: 1, hooks: { PreToolUse: "custom" } }),
  ]) {
    writeFileSync(path, value)
    const output = run()
    if (readFileSync(path, "utf8") !== value || !output.includes("чужой или изменённый")) throw new Error(`conflict overwritten: ${value}`)
  }
  const unowned = JSON.stringify(template(own))
  writeFileSync(path, unowned)
  const output = run()
  if (readFileSync(path, "utf8") !== unowned || !output.includes("чужой или изменённый")) throw new Error("unowned canonical legacy hook changed")
  rmSync(path)
  run()
  const snapshot = readFileSync(path, "utf8")
  run()
  if (readFileSync(path, "utf8") !== snapshot) throw new Error("repeat install changed canonical hook")
  console.log("copilot install: unowned, modified and malformed configs preserved; new install is idempotent")
} finally { rmSync(dir, { recursive: true, force: true }) }
