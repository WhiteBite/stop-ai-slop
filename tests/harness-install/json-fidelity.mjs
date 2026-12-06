#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { doctorHookConfig, doctorPackage } from "../../skill/scripts/src/ops/doctor-files.mjs"
import { agentHookSurfaces, parseInstallerJson } from "../../skill/scripts/src/ops/install.mjs"

const root = mkdtempSync(join(tmpdir(), "slop-install-json-")), cli = resolve("skill/scripts/scan.mjs")
const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
function run(dir, mode) { const out = spawnSync(process.execPath, [cli, mode], { cwd: dir, env, encoding: "utf8", timeout: 30000 }); assert.equal(out.error, undefined, out.error?.message); return out }
try {
  const cases = [
    '{"value":"\\ud800"}', '{"value":"\\u0000"}', '{"value":1e999}',
    '{"value":9007199254740992}', '{"nested":' + '['.repeat(65) + '0' + ']'.repeat(65) + '}',
    '{"array":[' + Array(100001).fill('0').join(',') + ']}',
  ]
  for (const [i, input] of cases.entries()) {
    const dir = join(root, String(i)); mkdirSync(dir); assert.equal(spawnSync("git", ["init", "-q", dir], { env }).status, 0)
    const pkg = join(dir, "package.json"), hook = join(dir, ".codex/hooks.json"); mkdirSync(dirname(hook), { recursive: true })
    const original = input + "\n"; writeFileSync(pkg, original); writeFileSync(hook, original)
    assert.throws(() => parseInstallerJson(input)); assert.throws(() => doctorPackage(pkg))
    const a = run(dir, "--install"); assert.equal(a.status, 2, a.stderr); assert.equal(readFileSync(pkg, "utf8"), original)
    assert.equal(existsSync(join(dir, ".git/hooks/pre-commit")), false)
    const b = run(dir, "--install-hooks"); assert.equal(b.status, 0, b.stderr); assert.equal(readFileSync(hook, "utf8"), original)
    assert.match(b.stdout, /пропущен/); assert.equal(doctorHookConfig(hook, agentHookSurfaces()[0]).status, "broken")
  }
  const good = '{"unicode":"\\ud83d\\ude00", "boundary":9007199254740991, "fraction":1.25}'
  assert.deepEqual(parseInstallerJson(good), JSON.parse(good))
  console.log("installer JSON: Unicode, finite/safe numbers and bounded structure preserve unsupported files")
} finally { rmSync(root, { recursive: true, force: true }) }
