#!/usr/bin/env node
// Execute the copied CLI with deliberately inconsistent vendored metadata.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { cpSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { loadRegistry } from "../../skill/scripts/vendor/harness-kit/src/index.mjs"
import { validateHarnessSurfaces } from "../../skill/scripts/src/ops/harness-surfaces.mjs"

const original = loadRegistry()
assert.deepEqual(validateHarnessSurfaces(original), [])
const temp = mkdtempSync(join(tmpdir(), "slop-adapter-registry-"))
const scripts = join(temp, "kit", "skill", "scripts"), project = join(temp, "project")
mkdirSync(project, { recursive: true }); cpSync(resolve("skill/scripts"), scripts, { recursive: true })
const registryPath = join(scripts, "vendor", "harness-kit", "registry", "harnesses.json")
const cli = join(scripts, "scan.mjs")
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES", "STOP_AI_SLOP_EXPERIMENTAL_NATIVE"]) delete env[key]
function run(script, args) {
  const p = spawnSync(process.execPath, [script, ...args], { cwd: project, env, encoding: "utf8", timeout: 30000 })
  assert.equal(p.error, undefined, p.error?.message); assert.equal(p.signal, null); return p
}
const cases = [
  ["hook shape", "--install-hooks", (r) => { r.harnesses.codex.hooks.shape = "root-events" }, /codex/],
  ["hook event", "--install-hooks", (r) => { r.harnesses.devin.hooks.events = ["PostToolUse"] }, /devin/],
  ["copilot timeout", "--install-hooks", (r) => { r.harnesses.copilot.hooks.entryFields.timeoutUnit = "timeoutMs" }, /copilot/],
  ["cursor envelope", "--install-hooks", (r) => { r.harnesses.cursor.hooks.envelope.version = 2 }, /cursor/],
  ["cursor timeout unit", "--install-hooks", (r) => { r.harnesses.cursor.hooks.entryFields.timeoutUnit = "timeoutSec" }, /cursor/],
  ["printed hook event", "--install-hooks", (r) => { r.harnesses.gemini.hooks.events = [] }, /gemini/],
  ["printed unknown path placeholder", "--install-hooks", (r) => { r.harnesses.gemini.hooks.config.project = ".gemini/{unknown}.json" }, /no value/],
  ["unsafe hook path", "--install-hooks", (r) => { r.harnesses.codex.hooks.config.project = "../outside.json" }, /codex/],
  ["duplicate hook target", "--install-hooks", (r) => { r.harnesses.devin.hooks.config.project = r.harnesses.codex.hooks.config.project }, /duplicate hook target/],
  ["overlapping hook target", "--install-hooks", (r) => { r.harnesses.devin.hooks.config.project = r.harnesses.codex.hooks.config.project + "/nested.json" }, /overlapping hook target/],
  ["nonadjacent overlapping hooks", "--install-hooks", (r) => { const p = r.harnesses.codex.hooks.config.project; r.harnesses.devin.hooks.config.project = p + "/nested.json"; r.harnesses.copilot.hooks.config.project = p + "-other" }, /overlapping hook target/],
  ["unsafe rule path", "--install-rules", (r) => { r.harnesses.cursor.rules[0].path = "../outside.mdc" }, /cursor/],
  ["rule format", "--install-rules", (r) => { r.harnesses.cursor.rules[0].format = "plain" }, /cursor/],
  ["rule marker", "--install-rules", (r) => { r.harnesses.copilot.rules[0].markers.close = "<!-- other -->" }, /copilot/],
  ["overlapping rule target", "--install-rules", (r) => { r.harnesses.cline.rules[0].path = r.harnesses.windsurf.rules[0].path + "/nested.md" }, /overlapping rule target/],
  ["duplicate rule target", "--install-rules", (r) => { r.harnesses.cline.rules[0].path = r.harnesses.windsurf.rules[0].path }, /duplicate rule target/],
]
try {
  writeFileSync(join(project, "sentinel"), "preserve\n")
  for (const [name, mode, modify, message] of cases) {
    const altered = JSON.parse(JSON.stringify(original)); modify(altered)
    writeFileSync(registryPath, JSON.stringify(altered))
    const out = run(cli, [mode, "--allow-local-paths"])
    assert.equal(out.status, 2, `${name}: ${out.stderr}`); assert.match(out.stderr, message, name)
    assert.deepEqual(readdirSync(project), ["sentinel"], `${name}: partial writes`)
    assert.equal(readFileSync(join(project, "sentinel"), "utf8"), "preserve\n")
    if (name === "hook event" || name === "duplicate hook target" || name === "overlapping rule target") {
      assert.notDeepEqual(validateHarnessSurfaces(altered), [])
      if (mode === "--install-hooks") {
        const doctor = run(cli, ["--doctor"]); assert.equal(doctor.status, 1); assert.match(doctor.stdout, /harness registry mismatch/)
      }
      const generator = run(join(scripts, "gen-harness-support.mjs"), ["--check"])
      assert.equal(generator.status, 1); assert.match(generator.stderr, /harness registry mismatch/)
    }
  }
  console.log(`harness adapter registry: ${cases.length} drift/collision cases reject before writes; doctor and docs generator report drift`)
} finally { rmSync(temp, { recursive: true, force: true }) }
