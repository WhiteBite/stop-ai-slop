import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
const cli = resolve("skill/scripts/scan.mjs")
const dir = mkdtempSync(join(tmpdir(), "slop-copilot-conflict-"))
const path = join(dir, ".github/hooks/stop-ai-slop.json")
const legacy = 'node "/old/stop-ai-slop/skill/scripts/scan.mjs" --pre-tool'
const own = { type: "command", command: legacy, timeoutSec: 30 }
const template = (entry) => ({ version: 1, hooks: { preToolUse: [entry] } })
function run() {
  const r = spawnSync(process.execPath, [cli, "--install-hooks"], { cwd: dir, encoding: "utf8" })
  if (r.error || r.status !== 0) throw new Error(`install failed: ${r.stderr || r.stdout || r.error}`)
  return r.stdout
}
try {
  mkdirSync(join(dir, ".github/hooks"), { recursive: true })
  for (const value of [
    "{ malformed",
    JSON.stringify(template({ type: "command", command: "foreign --pre-tool", timeoutSec: 30 })),
    JSON.stringify({ version: 1, hooks: { preToolUse: [own, { type: "command", command: "foreign", timeoutSec: 30 }] } }),
    JSON.stringify(template({ ...own, timeoutSec: 42 })),
    JSON.stringify(template({ ...own, extra: "custom" })),
    JSON.stringify({ ...template(own), custom: true }),
    JSON.stringify({ version: 2, hooks: { preToolUse: [own] } }),
    JSON.stringify({ version: 1, hooks: { preToolUse: "custom" } }),
  ]) {
    writeFileSync(path, value)
    const output = run()
    if (readFileSync(path, "utf8") !== value || !output.includes("чужой или изменённый")) throw new Error(`conflict overwritten: ${value}`)
  }
  writeFileSync(path, JSON.stringify(template(own)))
  run()
  const updated = JSON.parse(readFileSync(path, "utf8"))
  if (updated.hooks.preToolUse[0].command === legacy || !updated.hooks.preToolUse[0].command.includes(cli.replaceAll("\\", "/"))) throw new Error("canonical legacy hook was not refreshed")
  const snapshot = readFileSync(path, "utf8")
  run()
  if (readFileSync(path, "utf8") !== snapshot) throw new Error("repeat install changed canonical hook")
  console.log("copilot install: foreign, modified and malformed configs preserved; canonical legacy refresh passed")
} finally { rmSync(dir, { recursive: true, force: true }) }
