import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
const cli = resolve("skill/scripts/scan.mjs")
const home = mkdtempSync(join(tmpdir(), "slop-hook-symlink-"))
const legacy = 'node "/old/stop-ai-slop/skill/scripts/scan.mjs" --pre-tool'
const cases = [
  [".codex/hooks.json", { hooks: {} }],
  [".devin/hooks.v1.json", {}],
  [".github/hooks/stop-ai-slop.json", { version: 1, hooks: { preToolUse: [{ type: "command", command: legacy, timeoutSec: 30 }] } }],
  [".claude/settings.json", { hooks: {} }],
]
let supported = true
try {
  for (const [i, [rel, value]] of cases.entries()) {
    const root = join(home, `project-${i}`)
    const link = join(root, rel)
    const outside = join(home, `outside-${i}.json`)
    mkdirSync(dirname(link), { recursive: true })
    const contents = JSON.stringify(value)
    writeFileSync(outside, contents)
    try { symlinkSync(outside, link, "file") } catch (error) {
      if (["EPERM", "EACCES", "ENOSYS"].includes(error.code)) { supported = false; break }
      throw error
    }
    const result = spawnSync(process.execPath, [cli, "--install-hooks", "--epistemic"], { cwd: root, encoding: "utf8" })
    if (result.error) throw result.error
    if (result.status !== 2 || readFileSync(outside, "utf8") !== contents) throw new Error(`symlink not rejected safely: ${rel}`)
    for (const [other] of cases) if (other !== rel && existsSync(join(root, other))) throw new Error(`partial install occurred before rejecting ${rel}: ${other}`)
  }
  if (supported) {
    const root = join(home, "parent-project")
    const outside = join(home, "outside-dir")
    mkdirSync(root); mkdirSync(outside)
    symlinkSync(outside, join(root, ".devin"), process.platform === "win32" ? "junction" : "dir")
    const result = spawnSync(process.execPath, [cli, "--install-hooks", "--epistemic"], { cwd: root, encoding: "utf8" })
    if (result.error) throw result.error
    if (result.status !== 2 || existsSync(join(outside, "hooks.v1.json")) || existsSync(join(root, ".codex/hooks.json"))) throw new Error("symlinked parent did not abort before writes")
  }
  console.log(supported ? "hook install: symlinked targets and parents rejected before any surface changes" : "hook install: symlink tests skipped (platform permissions)")
} finally { rmSync(home, { recursive: true, force: true }) }
