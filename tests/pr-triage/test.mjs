import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const runner = resolve("skill/scripts/pr-triage.mjs")
const dir = mkdtempSync(join(tmpdir(), "slop-pr-triage-"))
const run = (cmd, args) => spawnSync(cmd, args, { cwd: dir, encoding: "utf8" })
function git(args) {
  const result = run("git", args)
  if (result.status !== 0) throw new Error(result.stderr)
}
try {
  mkdirSync(join(dir, "src"))
  writeFileSync(join(dir, "src/app.ts"), "export const x = 1\n")
  for (const args of [["init", "-q"], ["config", "user.email", "test@example.org"], ["config", "user.name", "Test"], ["add", "."], ["commit", "-qm", "initial"]]) git(args)
  writeFileSync(join(dir, "src/app.ts"), "export const x = 2\n")
  const event = join(dir, "event.json")
  writeFileSync(event, JSON.stringify({ pull_request: { body: "[describe changes]\nAll tests pass\n$(touch injected)" } }))
  const warning = run(process.execPath, [runner, "HEAD", "text", "false", "false", event])
  if (warning.status !== 0 || !warning.stdout.includes("prose/pr-slop") || !warning.stdout.includes("changed UI")) throw new Error(JSON.stringify(warning))
  const strict = run(process.execPath, [runner, "HEAD", "text", "true", "false", event])
  if (strict.status !== 1 || !strict.stdout.includes("PR description")) throw new Error(JSON.stringify(strict))
  if (existsSync(join(dir, "injected"))) throw new Error("PR body was executed")
  const json = run(process.execPath, [runner, "HEAD", "json", "false", "false", event])
  const documents = json.stdout.trim().split("\n").map((line) => JSON.parse(line))
  if (json.status !== 0 || documents.length !== 4 || !documents[3].diagnostics.some((d) => d.ruleId === "prose/pr-slop")) throw new Error(JSON.stringify(json))
  writeFileSync(join(dir, "src/app.ts"), "try { x() } catch (e) {}\n")
  const finding = run(process.execPath, [runner, "HEAD", "text", "false", "false", event])
  if (finding.status !== 1 || !finding.stdout.includes("integrity/empty-catch") || !finding.stdout.includes("PR description")) throw new Error(JSON.stringify(finding))
  const badRef = run(process.execPath, [runner, "no-such-ref", "text", "false", "false", event])
  if (badRef.status !== 2 || !badRef.stdout.includes("PR description")) throw new Error(JSON.stringify(badRef))
  writeFileSync(event, JSON.stringify({ push: {} }))
  const invalid = run(process.execPath, [runner, "HEAD", "text", "false", "false", event])
  if (invalid.status !== 2 || !invalid.stderr.includes("pull_request body")) throw new Error(JSON.stringify(invalid))
  console.log("pr-triage: PR event, warnings, strict mode and injection safety passed")
} finally { rmSync(dir, { recursive: true, force: true }) }
