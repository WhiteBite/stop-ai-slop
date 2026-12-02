#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const native = resolve(process.argv[2] ?? "target/debug/stop-ai-slop")
const dir = mkdtempSync(join(tmpdir(), "slop-native-harness-")), repo = join(dir, "repo"), plain = join(dir, "plain")
mkdirSync(repo); mkdirSync(plain)
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
function run(args, cwd = repo) {
  const out = spawnSync(native, args, { cwd, env, encoding: "utf8", timeout: 30000, maxBuffer: 16 * 1024 * 1024 })
  assert.equal(out.error, undefined, out.error?.message); assert.equal(out.signal, null)
  return out
}
function git(args) {
  const out = spawnSync("git", args, { cwd: repo, env, encoding: "utf8" })
  assert.equal(out.status, 0, out.stderr)
}
const key = (d) => JSON.stringify(d)
function diagnosticResult(args, cwd = repo) {
  const out = run([...args, "--format", "json"], cwd)
  assert.ok([0, 1].includes(out.status), `${args}: ${out.stderr}`)
  return JSON.parse(out.stdout).diagnostics
}
function compareParts(mode = [], opts = []) {
  const harness = diagnosticResult(["--harness", ...mode, ...opts])
  const l1 = diagnosticResult([...mode])
  const others = ["--integrity", "--arch", "--drift", "--clones"].flatMap((flag) => diagnosticResult([flag, ...mode, ...(flag === "--arch" ? opts : [])]))
  assert.deepEqual(harness.map(key).sort(), [...l1, ...others].map(key).sort())
  return harness
}
try {
  git(["init", "-q"])
  writeFileSync(join(repo, "a.ts"), "import './b'\nconst x = 1\n// alpha beta\n// gamma delta\ntry { fetchData() } catch (e) {}\n")
  writeFileSync(join(repo, "b.ts"), "import './a'\nexport const b = 1\n")
  const findings = compareParts()
  assert.ok(findings.some((f) => f.ruleId === "multi-line-comment"))
  assert.ok(findings.some((f) => f.ruleId === "integrity/empty-catch"))
  assert.ok(findings.some((f) => f.ruleId === "arch/module-cycle"))
  const arch = compareParts([], ["--max-file-lines", "2"])
  assert.ok(arch.some((f) => f.ruleId === "arch/long-file"))
  for (const format of ["text", "sarif", "agent"]) {
    const out = run(["--harness", "--format", format])
    assert.equal(out.status, 1, out.stderr); assert.ok(out.stdout.length > 0)
    if (format === "sarif") assert.ok(JSON.parse(out.stdout).runs.length)
  }
  assert.equal(run(["--harness", "--strict"]).status, 1)
  assert.equal(run(["--harness", "--integrity"]).status, 2)
  assert.equal(run(["--harness", "--clone-min-lines", "4"]).status, 1)
  git(["add", "."]); git(["-c", "user.email=a@b", "-c", "user.name=test", "commit", "-qm", "initial"])
  writeFileSync(join(repo, "a.ts"), "import './b'\nconst x = 1\n// alpha beta\n// gamma delta\ntry { fetchData() } catch (e) {}\n// additional words\n// additional comments\n")
  git(["add", "a.ts"])
  compareParts(["--staged"]); compareParts(["--diff", "HEAD"])
  const skipped = run(["--harness", "--staged"], plain)
  assert.equal(skipped.status, 0); assert.match(skipped.stdout, /not a git repository/)
  writeFileSync(join(plain, "a.ts"), "const a = 1\n// alpha beta\n// gamma delta\n")
  writeFileSync(join(plain, ".stop-ai-slop.yaml"), "rules:\n  multi-line-comment: warning\n")
  assert.equal(run(["--harness"], plain).status, 0)
  assert.equal(run(["--harness", "--strict"], plain).status, 1)
  writeFileSync(join(plain, ".stop-ai-slop.yaml"), "unsupportedOption: true\n")
  const invalid = run(["--harness"], plain)
  assert.equal(invalid.status, 2); assert.equal(invalid.stdout, "")
  console.log("native harness: five layers, four formats, config, staged/diff and fail-closed errors passed")
} finally { rmSync(dir, { recursive: true, force: true }) }
