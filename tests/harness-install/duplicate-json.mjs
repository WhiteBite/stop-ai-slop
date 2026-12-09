#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { parseInstallerJson } from "../../skill/scripts/src/ops/install.mjs"
import { initGit, isolateGitEnvironment } from "./git-fixture.mjs"

isolateGitEnvironment()

const cli = resolve("skill/scripts/scan.mjs"), temp = mkdtempSync(join(tmpdir(), "slop-duplicate-json-"))
const positive = [
  '{"a":1,"a":2}', '{"a":1,"\\u0061":2}', '{"nested":{"x":1,"x":2}}',
  '{"array":[{"x":1,"x":2}]}', '{"__proto__":1,"__proto__":2}',
  '{"escaped\\\"key":1,"escaped\\\"key":2}',
]
const negative = [
  '{}', '{"a":1,"b":2}', '{"left":{"x":1},"right":{"x":2}}',
  '{"array":[{"x":1},{"x":2}]}', '{"x":"a:b", "a:b":"x"}',
  '{"a":"brace } quote \\\" colon :", "b":[{"a":1}]}',
]
for (const text of positive) { JSON.parse(text); assert.throws(() => parseInstallerJson(text), /duplicate JSON key/, text) }
for (const text of negative) { JSON.parse(text); assert.deepEqual(parseInstallerJson(text), JSON.parse(text), text) }
function run(dir, args) {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd: dir, env: { ...process.env, STOP_AI_SLOP_LANG: "en" }, encoding: "utf8", timeout: 30000 })
  assert.equal(result.error, undefined, result.error?.message)
  return result
}
function put(dir, rel, contents) {
  const path = join(dir, rel); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, contents)
  return path
}
try {
  for (const [index, text] of ['{"name":"one","name":"two"}\n', '{"scripts":{"test":"first","\\u0074est":"second"}}\n'].entries()) {
    const dir = join(temp, `package-${index}`), pkg = put(dir, "package.json", text)
    initGit(dir)
    const out = run(dir, ["--install"])
    assert.equal(out.status, 2); assert.match(out.stderr, /duplicate keys/)
    assert.equal(readFileSync(pkg, "utf8"), text)
    assert.equal(existsSync(join(dir, ".git/hooks/pre-commit")), false)
  }
  for (const [index, rel] of [".codex/hooks.json", ".devin/hooks.v1.json", ".claude/settings.json"].entries()) {
    const dir = join(temp, `hook-${index}`), text = '{"hooks":{"PreToolUse":[],"\\u0050reToolUse":[{"command":"foreign"}]}}\n'
    const file = put(dir, rel, text)
    const out = run(dir, ["--install-hooks", "--epistemic", "--allow-local-paths"])
    assert.equal(out.status, 0, out.stderr)
    assert.equal(readFileSync(file, "utf8"), text)
    assert.ok(out.stdout.split("\n").some((line) => line.includes(rel) && line.includes("пропущен")))
  }
  const dir = join(temp, "copilot"), path = ".github/hooks/stop-ai-slop.json"
  const scanner = cli.replaceAll("\\", "/")
  const text = `{"version":1,"hooks":{"preToolUse":[{"type":"command","command":"other","command":${JSON.stringify(`node "${scanner}" --pre-tool`)},"timeoutSec":30}]}}\n`
  JSON.parse(text)
  const file = put(dir, path, text), out = run(dir, ["--install-hooks", "--allow-local-paths"])
  assert.equal(out.status, 0, out.stderr); assert.equal(readFileSync(file, "utf8"), text)
  assert.ok(out.stdout.includes("чужой или изменённый"))
  const invalidUtf8 = Buffer.concat([Buffer.from('{"name":"'), Buffer.from([0xff]), Buffer.from('"}\n')])
  const badPackageDir = join(temp, "bad-package-utf8"), badPackage = put(badPackageDir, "package.json", invalidUtf8)
  initGit(badPackageDir)
  const badPackageResult = run(badPackageDir, ["--install"])
  assert.equal(badPackageResult.status, 2); assert.match(badPackageResult.stderr, /UTF-8/)
  assert.deepEqual(readFileSync(badPackage), invalidUtf8)
  assert.equal(existsSync(join(badPackageDir, ".git/hooks/pre-commit")), false)
  for (const [index, rel] of [".codex/hooks.json", ".devin/hooks.v1.json", ".claude/settings.json", ".github/hooks/stop-ai-slop.json"].entries()) {
    const badDir = join(temp, `bad-hook-utf8-${index}`), badFile = put(badDir, rel, invalidUtf8)
    const badResult = run(badDir, ["--install-hooks", "--epistemic", "--allow-local-paths"])
    assert.equal(badResult.status, 0, badResult.stderr); assert.deepEqual(readFileSync(badFile), invalidUtf8)
    assert.ok(badResult.stdout.split("\n").some((line) => line.includes(rel) && line.includes("UTF-8")))
  }
  console.log("install JSON: duplicate keys, escaped aliases, nesting, UTF-8 and independent objects covered")
} finally { rmSync(temp, { recursive: true, force: true }) }
