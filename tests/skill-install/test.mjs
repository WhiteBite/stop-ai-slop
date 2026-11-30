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
  const run = (args) => spawnSync(process.execPath, [scanner, ...args], { cwd: dir, encoding: "utf8" })
  const version = run(["--version"])
  if (version.status !== 0 || version.stdout.trim() !== expected) throw new Error(JSON.stringify(version))
  writeFileSync(join(dir, "app.ts"), "// Step 1: parse\nexport const x = 1\n")
  const scan = run(["scan", "app.ts", "--format", "sarif"])
  const result = JSON.parse(scan.stdout)
  if (result.runs[0].tool.driver.version !== expected || result.runs[0].results.length !== 1) throw new Error(JSON.stringify(result))
  console.log("skill copy: scan and bundled version passed")
} finally { rmSync(dir, { recursive: true, force: true }) }
