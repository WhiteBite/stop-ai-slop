#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { isNotARepoError } from "../../skill/scripts/src/runtime/git.mjs"
import { initGit, isolateGitEnvironment } from "../harness-install/git-fixture.mjs"
isolateGitEnvironment(); process.env.STOP_AI_SLOP_LANG = "en"
const parent = mkdtempSync(join(tmpdir(), "slop-missing-git-")), repo = join(parent, "repo"), outside = join(parent, "outside"), empty = join(parent, "empty"), cli = resolve("skill/scripts/scan.mjs"), coship = resolve("skill/scripts/check-coship.mjs")
function run(file, cwd, args, env = process.env, input) { const r = spawnSync(process.execPath, [file, ...args], { cwd, env, input, encoding: "utf8", timeout: 30000 }); assert.equal(r.error, undefined, r.error?.message); return r }
try {
  assert.equal(isNotARepoError({ code: "ENOENT", stderr: "" }), false)
  assert.equal(isNotARepoError({ code: "ENOENT", stderr: "not a git repository" }), false)
  assert.equal(isNotARepoError({ status: 128, stderr: "fatal: not a git repository" }), true)
  initGit(repo); mkdirSync(outside); mkdirSync(empty)
  writeFileSync(join(repo, "a.ts"), "const a = 1\n"); writeFileSync(join(outside, "a.ts"), "const a = 1\n")
  const env = { ...process.env, PATH: empty, Path: empty }
  for (const cwd of [repo, outside]) {
    for (const [file, args] of [[cli, ["scan"]], [cli, ["--staged"]], [cli, ["--diff", "HEAD"]], [cli, ["--harness", "--staged"]], [coship, ["--staged"]], [coship, ["--diff", "HEAD"]]]) {
      const r = run(file, cwd, args, env); assert.equal(r.status, 2, `${file} ${args}: ${r.stdout} ${r.stderr}`); assert.match(r.stderr, /ENOENT|spawn.*git/i)
    }
    const input = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "slop_scan", arguments: { path: "." } } },
    ].map(JSON.stringify).join("\n") + "\n"
    const r = run(cli, cwd, ["--mcp"], env, input); assert.equal(r.status, 0, r.stderr)
    const response = r.stdout.trim().split("\n").map(JSON.parse).find((x) => x.id === 2)
    assert.ok(response.error || response.result?.isError, JSON.stringify(response))
  }
  for (const [file, args] of [[cli, ["--staged"]], [cli, ["--diff", "HEAD"]], [coship, ["--staged"]]]) assert.equal(run(file, outside, args).status, 0)
  assert.equal(run(cli, outside, ["scan"]).status, 0)
  console.log("missing Git: scan, diff, coship and MCP fail closed; real non-repo still supported")
} finally { rmSync(parent, { recursive: true, force: true }) }
