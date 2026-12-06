#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { extname, join, resolve } from "node:path"
import { initGit, isolateGitEnvironment } from "../harness-install/git-fixture.mjs"
const items = JSON.parse(readFileSync(new URL("challenge.json", import.meta.url), "utf8")), cli = resolve("skill/scripts/scan.mjs")
isolateGitEnvironment(); process.env.STOP_AI_SLOP_LANG = "en"; process.env.STOP_AI_SLOP_NO_BREAKER = "1"
for (const key of ["NODE_OPTIONS", "NODE_PATH", "STOP_AI_SLOP_INTEGRITY"]) delete process.env[key]
const root = mkdtempSync(join(tmpdir(), "slop-quality-surfaces-"))
function git(...args) { const r = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { cwd: root, encoding: "utf8", timeout: 30000 }); assert.equal(r.status, 0, r.stderr); return r.stdout }
function run(args, input) { const r = spawnSync(process.execPath, [cli, ...args], { cwd: root, input, encoding: "utf8", timeout: 30000 }); assert.equal(r.error, undefined, r.error?.message); return r }
function report(args) {
  const r = run([...args, "--format", "json", "--strict"]); assert.ok([0, 1].includes(r.status), `${args}: ${r.stderr}`)
  const json = JSON.parse(r.stdout); assert.ok(Array.isArray(json.diagnostics)); return json.diagnostics
}
function hit(diagnostics, path, rule) { return diagnostics.some((d) => d.location.path === path && d.ruleId === rule) }
try {
  initGit(root); mkdirSync(join(root, "cases")); mkdirSync(join(root, "hooks")); git("commit", "--allow-empty", "-qm", "base")
  for (const item of items) {
    assert.match(item.id, /^[a-z0-9-]+$/); assert.match(item.file, /\.(ts|py|go|rs)$/)
    item.path = `cases/${item.id}${extname(item.file)}`
    writeFileSync(join(root, item.path), item.lines.join("\n") + "\n")
  }
  git("add", "cases")
  const full = report(["scan", "cases"]), staged = report(["--staged"]), diff = report(["--diff", "HEAD"])
  const counts = Object.fromEntries(["full", "staged", "hook"].map((k) => [k, { tp: 0, fn: 0, fp: 0, tn: 0 }]))
  const differences = []
  for (const item of items) {
    const fullHit = hit(full, item.path, item.rule), stagedHit = hit(staged, item.path, item.rule), diffHit = hit(diff, item.path, item.rule)
    assert.equal(stagedHit, diffHit, `${item.id}: staged and reference diff differ`)
    const hookPath = join(root, "hooks", `${item.id}${extname(item.file)}`)
    const input = JSON.stringify({ tool_name: "Write", tool_input: { file_path: hookPath, content: item.lines.join("\n") + "\n" } })
    const hook = run(["--pre-tool"], input); assert.ok([0, 2].includes(hook.status), `${item.id}: ${hook.stderr}`)
    const hookHit = hook.stderr.includes(`${item.rule} [error]`)
    for (const [mode, result] of [["full", fullHit], ["staged", stagedHit], ["hook", hookHit]]) {
      counts[mode][item.positive ? (result ? "tp" : "fn") : (result ? "fp" : "tn")]++
    }
    if (fullHit !== stagedHit || stagedHit !== hookHit) differences.push(`${item.id}:${Number(fullHit)}${Number(stagedHit)}${Number(hookHit)}`)
  }
  const anchor = items.find((item) => item.id === "multi-narration-ts")
  assert.ok(hit(staged, anchor.path, anchor.rule)); assert.ok(hit(full, anchor.path, anchor.rule))
  writeFileSync(join(root, ".stop-ai-slop.yaml"), "rules:\n  multi-line-comment: off\n")
  for (const args of [["scan", "cases"], ["--staged"], ["--diff", "HEAD"]]) assert.equal(hit(report(args), anchor.path, anchor.rule), false, args.join(" "))
  const hook = run(["--pre-tool"], JSON.stringify({ tool_name: "Write", tool_input: { file_path: join(root, "hooks", "config.ts"), content: anchor.lines.join("\n") + "\n" } }))
  assert.ok(!hook.stderr.includes("multi-line-comment [error]"))
  for (const [mode, count] of Object.entries(counts)) console.log(`${mode}: TP=${count.tp} FN=${count.fn} FP=${count.fp} TN=${count.tn}`)
  console.log(`surface differences (${differences.length}): ${differences.join(", ") || "none"}`)
  console.log(`quality surfaces: ${items.length} synthetic cases; selected rule only, disagreements reported`)
} finally { rmSync(root, { recursive: true, force: true }) }
