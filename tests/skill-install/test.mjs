import { spawnSync } from "node:child_process"
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const root = resolve(".")
const expected = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version
const dir = mkdtempSync(join(tmpdir(), "slop-skill-copy-"))
try {
  const skill = join(dir, ".claude/skills/stop-ai-slop")
  mkdirSync(join(dir, ".claude/skills"), { recursive: true })
  cpSync(join(root, "skill"), skill, { recursive: true })
  writeFileSync(join(dir, ".claude/skills/package.json"), JSON.stringify({ name: "unrelated", version: "99.0.0" }))
  const scanner = join(skill, "scripts/scan.mjs")
  const run = (args) => spawnSync(process.execPath, [scanner, ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, STOP_AI_SLOP_LANG: "en" } })
  const version = run(["--version"])
  if (version.status !== 0 || version.stdout.trim().replace(/\+rules\.\d+$/, "") !== expected) throw new Error(JSON.stringify(version))
  writeFileSync(join(dir, "app.ts"), "// Step 1: parse\nexport const x = 1\n")
  const scan = run(["scan", "app.ts", "--format", "sarif"])
  const result = JSON.parse(scan.stdout)
  if ((result.runs[0].tool.driver.version ?? "").replace(/\+rules\.\d+$/, "") !== expected || result.runs[0].results.length !== 1) throw new Error(JSON.stringify(result))
  const kitRoot = join(skill, "scripts/vendor/harness-kit")
  const manifest = JSON.parse(readFileSync(join(kitRoot, "manifest.json"), "utf8"))
  const lock = JSON.parse(readFileSync(join(kitRoot, "harness-kit.lock"), "utf8"))
  if (manifest.kitVersion !== lock.kitVersion) throw new Error("copied harness-kit version does not match lock")
  const codexDir = join(dir, ".codex")
  mkdirSync(codexDir, { recursive: true })
  const codexPath = join(codexDir, "hooks.json")
  const foreign = { matcher: "Write", hooks: [{ type: "command", command: "node foreign-check.mjs" }] }
  writeFileSync(codexPath, JSON.stringify({ hooks: { PreToolUse: [foreign] } }))
  const unmodified = readFileSync(codexPath, "utf8")
  const refused = run(["--install-hooks"])
  if (refused.status !== 2 || !refused.stderr.includes("portable scanner command unavailable") || readFileSync(codexPath, "utf8") !== unmodified) {
    throw new Error(`untracked copied skill hook install did not fail closed: ${JSON.stringify(refused)}`)
  }
  const install = run(["--install-hooks", "--allow-local-paths"])
  if (install.status !== 0) throw new Error(`copied skill hook install failed: ${install.stderr}`)
  const installed = readFileSync(codexPath, "utf8")
  const entries = JSON.parse(installed).hooks.PreToolUse
  const command = entries.flatMap((entry) => entry.hooks ?? []).map((hook) => hook.command)
  if (!command.includes("node foreign-check.mjs") || !command.some((cmd) => cmd.includes(scanner.replaceAll("\\", "/")) && cmd.includes("--pre-tool"))) {
    throw new Error(`copied skill hook install lost foreign entry or did not reference the copy: ${installed}`)
  }
  const repeat = run(["--install-hooks", "--allow-local-paths"])
  if (repeat.status !== 0 || readFileSync(codexPath, "utf8") !== installed) throw new Error("copied skill hook install is not idempotent")
  console.log("skill copy: scan, bundled version and harness-kit hook install passed")
} finally { rmSync(dir, { recursive: true, force: true }) }
