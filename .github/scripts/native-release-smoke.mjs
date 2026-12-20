#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../..", import.meta.url))
const binary = resolve(process.argv[2] ?? "")
if (!process.argv[2] || !lstatSync(binary).isFile()) throw new Error("usage: native-release-smoke.mjs <binary>")
const expectedVersion = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version
const run = (command, args, cwd, input = undefined) => spawnSync(command, args, { cwd, input, encoding: "utf8", timeout: 60000 })
const output = (result) => `${result.stdout ?? ""}\n${result.stderr ?? ""}`
const assertRun = (result, status, context) => {
  assert.ifError(result.error)
  assert.equal(result.status, status, `${context}: exit ${result.status}\n${output(result)}`)
}
const git = (cwd, ...args) => {
  const result = run("git", args, cwd)
  assertRun(result, 0, `git ${args.join(" ")}`)
}

const version = run(binary, ["--version"], root)
assertRun(version, 0, "--version")
assert.equal(version.stdout.trim().replace(/\+rules\.\d+$/, ""), expectedVersion, `--version: expected ${expectedVersion}, got ${version.stdout.trim()}`)

const scratch = mkdtempSync(join(tmpdir(), "slop-native-release-"))
try {
  writeFileSync(join(scratch, "bad.js"), "// This used to be broken.\nconst value = 1\n")
  writeFileSync(join(scratch, "good.js"), "const value = 1\n")

  const finding = run(binary, ["scan", "bad.js"], scratch)
  assertRun(finding, 1, "fixture scan")
  assert.match(output(finding), /changelog-marker/, `fixture scan missed the seeded finding\n${output(finding)}`)

  const clean = run(binary, ["scan", "good.js"], scratch)
  assertRun(clean, 0, "clean fixture scan")

  const hookInput = JSON.stringify({ tool_name: "Write", tool_input: { file_path: "hook.ts", content: "// first\n// second\n" } })
  const hook = run(binary, ["--pre-tool-native"], scratch, hookInput)
  assertRun(hook, 2, "native pre-tool hook")
  assert.match(output(hook), /multi-line-comment/, `native pre-tool hook missed the seeded finding\n${output(hook)}`)

  git(scratch, "init", "-q")
  git(scratch, "config", "user.email", "native-release@example.invalid")
  git(scratch, "config", "user.name", "Native Release Smoke")
  writeFileSync(join(scratch, "bad.js"), "const value = 1\n")
  git(scratch, "add", "good.js", "bad.js")
  git(scratch, "commit", "-qm", "initial")
  writeFileSync(join(scratch, "bad.js"), "// This used to be broken.\nconst value = 1\n")
  git(scratch, "add", "bad.js")

  const staged = run(binary, ["--staged"], scratch)
  assertRun(staged, 1, "--staged scan")
  assert.match(output(staged), /changelog-marker/, `--staged scan missed the seeded finding\n${output(staged)}`)

  console.log(`native release smoke: ${expectedVersion} version, fixture scan, direct hook and staged scan passed`)
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
