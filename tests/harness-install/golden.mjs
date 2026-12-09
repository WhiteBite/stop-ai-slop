import { createHash } from "node:crypto"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const scanner = resolve(process.env.SLOP_GOLDEN_SCANNER ?? "skill/scripts/scan.mjs")
const fixture = fileURLToPath(new URL("./kit-1.10-golden.json", import.meta.url))
const dir = mkdtempSync(join(tmpdir(), "slop-kit-golden-"))
const put = (rel, content) => { const path = join(dir, rel); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content) }
const run = (cmd, args) => { const r = spawnSync(cmd, args, { cwd: dir, encoding: "utf8" }); if (r.error || r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed: ${r.stderr || r.stdout || r.error}`); return r }
const foreign = { matcher: "Write", hooks: [{ type: "command", command: "other-tool --pre-tool" }] }
const files = [
  "package.json", ".git/hooks/pre-commit", ".git/hooks/commit-msg", ".codex/hooks.json", ".devin/hooks.v1.json", ".github/hooks/stop-ai-slop.json", ".claude/settings.json",
  ".cursor/rules/stop-ai-slop.mdc", ".windsurfrules", "CONVENTIONS.md", ".clinerules", ".devin/rules/stop-ai-slop.md", ".github/copilot-instructions.md",
]
try {
  run("git", ["init", "-q"])
  put("package.json", '{\n  "name": "fixture",\n  "scripts": { "test": "echo test" }\n}\n')
  put(".git/hooks/pre-commit", "#!/bin/sh\necho foreign\n")
  put(".codex/hooks.json", JSON.stringify({ hooks: { PreToolUse: [foreign] }, keep: true }, null, 2) + "\n")
  put(".devin/hooks.v1.json", JSON.stringify({ PreToolUse: [foreign], keep: true }, null, 2) + "\n")
  put(".claude/settings.json", JSON.stringify({ hooks: { Stop: [foreign] }, keep: true }, null, 2) + "\n")
  put(".github/copilot-instructions.md", "# Existing instructions\nLeave these intact.\n")
  for (const args of [["--install"], ["--install-hooks", "--epistemic"], ["--install-rules"]]) run(process.execPath, [scanner, ...args])
  const oldPath = scanner.replaceAll("\\", "/")
  const digest = Object.fromEntries(files.map((file) => {
    if (!existsSync(join(dir, file))) throw new Error(`missing installed file: ${file}`)
    const bytes = readFileSync(join(dir, file), "utf8").replaceAll(oldPath, "<SCANNER>")
    return [file, createHash("sha256").update(bytes).digest("hex")]
  }))
  if (process.platform !== "win32" && (statSync(join(dir, ".git/hooks/pre-commit")).mode & 0o111) === 0) throw new Error("pre-commit is not executable")
  const content = JSON.stringify({ baseline: "harness-kit v1.10.5, stop-ai-slop 71905f3", sha256: digest }, null, 2) + "\n"
  if (process.argv[2] === "--write-baseline") { writeFileSync(fixture, content); console.log("harness golden: baseline written") }
  else if (readFileSync(fixture, "utf8") !== content) throw new Error(`installed config bytes differ from kit v1.10.5 baseline: ${content}`)
  else console.log(`harness golden: ${files.length} installed files match kit v1.10.5`)
} finally { rmSync(dir, { recursive: true, force: true }) }
