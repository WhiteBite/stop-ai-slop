#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const cli = fileURLToPath(new URL("../../skill/scripts/scan.mjs", import.meta.url))
const native = process.argv[2] ? resolve(process.argv[2]) : null
const dir = realpathSync(mkdtempSync(join(tmpdir(), "slop-coship-regression-")))
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
const source = join(dir, "a.ts"), baseline = join(dir, "stop-ai-slop.baseline.txt")
function run(command, args) {
  const out = spawnSync(command, args, { cwd: dir, env, encoding: "utf8", timeout: 30000 })
  assert.equal(out.error, undefined, out.error?.message); assert.equal(out.signal, null)
  return out
}
function git(...args) {
  const out = run("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args])
  assert.equal(out.status, 0, out.stderr)
}
function scan(binary, args) { return binary === native ? run(binary, args) : run(process.execPath, [cli, ...args]) }
try {
  git("init", "-q")
  const original = "const x = 1\n// alpha beta\n// gamma delta\nconst y = 2\n"
  writeFileSync(source, original)
  const write = run(process.execPath, [cli, "--baseline-write"])
  assert.equal(write.status, 0, write.stderr)
  const saved = readFileSync(baseline, "utf8")
  assert.match(saved, /fp:[0-9a-f]{16}/)
  git("add", "a.ts", "stop-ai-slop.baseline.txt"); git("commit", "-qm", "baseline")
  for (const bin of [cli, ...(native ? [native] : [])]) {
    const clean = scan(bin, ["scan", "a.ts", "--format", "json"])
    assert.equal(clean.status, 0, clean.stderr)
    assert.deepEqual(JSON.parse(clean.stdout).diagnostics, [])
  }
  writeFileSync(source, original + "const z = 3\n// alpha beta\n// gamma delta\nconst t = 4\n")
  git("add", "a.ts")
  for (const bin of [cli, ...(native ? [native] : [])]) for (const mode of [["scan", "a.ts"], ["--staged"], ["--diff", "HEAD"], ["--harness", "--staged"], ["--harness", "--diff", "HEAD"]]) {
    const out = scan(bin, [...mode, "--format", "json"])
    assert.equal(out.status, 1, `${mode}: ${out.stderr} ${out.stdout}`)
    const findings = JSON.parse(out.stdout).diagnostics
    assert.ok(findings.some((d) => d.ruleId === "multi-line-comment" || d.code?.value === "multi-line-comment"), `${mode}: new duplicate must remain visible`)
  }
  assert.equal(readFileSync(baseline, "utf8"), saved, "scans must not rewrite baseline")
  writeFileSync(baseline, "# v1\na.ts:2\n")
  writeFileSync(source, "const x = 1\n// new alpha\n// new beta\nconst y = 2\n")
  git("add", "a.ts")
  for (const bin of [cli, ...(native ? [native] : [])]) for (const mode of [["--staged"], ["--diff", "HEAD"], ["--harness", "--staged"]]) {
    const out = scan(bin, [...mode, "--format", "json"])
    assert.equal(out.status, 1, `v1 same-line replacement ${mode}: ${out.stderr} ${out.stdout}`)
  }
  console.log(`baseline co-ship: full baseline, duplicate additions and v1 replacements in staged/diff/harness${native ? ", Node/native" : ""} passed`)
} finally { rmSync(dir, { recursive: true, force: true }) }
