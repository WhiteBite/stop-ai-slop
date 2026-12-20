#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../..", import.meta.url))
const scanner = join(root, "skill/scripts/scan.mjs"), native = resolve(process.argv[2] ?? "target/debug/stop-ai-slop")
const dir = mkdtempSync(join(tmpdir(), "slop-hook-config-")), cwd = join(dir, "nested")
mkdirSync(cwd)
const git = spawnSync("git", ["init", "-q", dir], { encoding: "utf8" }); assert.equal(git.status, 0, git.stderr)
const yaml = join(dir, ".stop-ai-slop.yaml"), state = join(dir, "state.json")
const payload = (path, content) => JSON.stringify({ tool_name: "Write", tool_input: { file_path: path, content } })
const multiline = payload("src/file.ts", "// first comment\n// second comment\nconst x = 1\n")
const cases = [
  ["no config", "", multiline, 2],
  ["exclude paths ignored by hook", "excludePaths:\n  - nested/src\n", multiline, 2],
  ["config matches repository", readFileSync(join(root, ".stop-ai-slop.yaml"), "utf8"), multiline, 2],
  ["off", "rules:\n  multi-line-comment: off\n", multiline, 0],
  ["warning", "rules:\n  multi-line-comment: warning\n", multiline, 0],
  ["override wildcard", "overrides:\n  - paths: nested/src/*\n    rules:\n      multi-line-comment: off\n", multiline, 0],
  ["override outside", "overrides:\n  - paths: other/**\n    rules:\n      multi-line-comment: off\n", multiline, 2],
  ["override recursive", "overrides:\n  - paths: nested/**\n    rules:\n      multi-line-comment: off\n", multiline, 0],
  ["override list", "overrides:\n  - paths:\n    - other\n    - nested/src\n    rules:\n      multi-line-comment: off\n", multiline, 0],
  ["last override wins", "rules:\n  multi-line-comment: off\noverrides:\n  - paths: nested/**\n    rules:\n      multi-line-comment: error\n", multiline, 2],
  ["last override off", "rules:\n  multi-line-comment: error\noverrides:\n  - paths: nested/src\n    rules:\n      multi-line-comment: warning\n  - paths: nested/src\n    rules:\n      multi-line-comment: off\n", multiline, 0],
  ["generated path", "generatedPaths:\n  - nested/src\n", multiline, 0],
  ["scan generated overrides", "generatedPaths:\n  - nested/src\nscanGenerated: true\n", multiline, 2],
  ["comment length", "maxCommentLength: 10\n", payload("src/file.ts", "// " + "x".repeat(32)), 2],
  ["ticket regexp promoted", "ticketPattern: 'ABC-[0-9]+'\nrules:\n  vend/ticket-ref: error\n", payload("src/file.ts", "// ABC-123 tracking detail"), 2],
  ["ticket regexp mismatch", "ticketPattern: 'ABC-[0-9]+'\nrules:\n  vend/ticket-ref: error\n", payload("src/file.ts", "// XYZ-123 tracking detail"), 0],
  ["harness rules do not suppress extra checks", "harnessRules:\n  integrity/test-skip: off\n", payload("src/a.test.ts", "it.skip('fails', () => {})"), null],
]
for (const pattern of ["nested/src/*", "nested/**", "nested/src/file.ts", "nested/src", "other/**"]) {
  for (const severity of ["off", "warning", "error"]) {
    const matched = pattern !== "other/**"
    cases.push([`matrix-${pattern}-${severity}`, `overrides:\n  - paths: ${pattern}\n    rules:\n      multi-line-comment: ${severity}\n`, multiline, matched && severity !== "error" ? 0 : 2])
  }
}
const unsupported = [
  "ticketPattern: '(?:ABC)-[0-9]+'\n", "ticketPattern: '['\n", "rules:\n  not-a-rule: off\n",
  "overrides:\n    - paths: nested/**\n      rules:\n        multi-line-comment: off\n",
  "overrides:\n  - paths: [nested/src, other]\n", "generatedPaths:\n  - 'nested/src'\n", "unknownKey: true\n",
]
function run(executable, args, input, extra = {}, spawnCwd = cwd) {
  const env = { ...process.env, STOP_AI_SLOP_NO_BREAKER: "1", STOP_AI_SLOP_LANG: "en", ...extra }
  const result = spawnSync(executable, args, { cwd: spawnCwd, input, env, encoding: "utf8", timeout: 15000 })
  assert.equal(result.error, undefined, result.error?.message); assert.equal(result.signal, null)
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}
let count = 0
try {
  for (const [name, config, input, expected] of cases) {
    writeFileSync(yaml, config)
    for (const lang of ["en", "ru"]) for (const integrity of ["0", "1"]) {
      const env = { STOP_AI_SLOP_LANG: lang, STOP_AI_SLOP_INTEGRITY: integrity }
      const nativeResult = run(native, ["--pre-tool-native"], input, env)
      assert.notEqual(nativeResult.status, 75, `${name} delegated unexpectedly`)
      assert.deepEqual(nativeResult, run(process.execPath, [scanner, "--pre-tool"], input, env), `${name}/${lang}/${integrity}`)
      if (expected !== null) assert.equal(nativeResult.status, expected, name)
      else assert.equal(nativeResult.status, integrity === "1" ? 2 : 0, name)
      count++
    }
  }
  if (process.platform === "win32") {
    writeFileSync(yaml, "overrides:\n  - paths: nested/src/*\n    rules:\n      multi-line-comment: off\n")
    const aliasCwd = cwd.toLowerCase()
    const env = { STOP_AI_SLOP_LANG: "en", STOP_AI_SLOP_INTEGRITY: "0" }
    assert.deepEqual(
      run(native, ["--pre-tool-native"], multiline, env, aliasCwd),
      run(process.execPath, [scanner, "--pre-tool"], multiline, env, aliasCwd),
      "override wildcard through a case-alias cwd",
    )
    count++
  }
  for (const config of unsupported) {
    writeFileSync(yaml, config); writeFileSync(state, "{state remains unchanged}")
    const result = run(native, ["--pre-tool-native"], multiline, { STOP_AI_SLOP_NO_BREAKER: "0", STOP_AI_SLOP_STATE: state })
    assert.equal(result.status, 2, config); assert.equal(result.stdout, "", config)
    assert.match(result.stderr, /could not evaluate this payload/, config)
    assert.equal(readFileSync(state, "utf8"), "{state remains unchanged}")
  }
  console.log(`native hook config: ${count} process comparisons, ${unsupported.length} safe fallbacks`)
} finally { rmSync(dir, { recursive: true, force: true }) }
