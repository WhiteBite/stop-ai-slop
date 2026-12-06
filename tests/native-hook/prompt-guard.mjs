#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../..", import.meta.url))
const native = resolve(process.argv[2] ?? "target/debug/stop-ai-slop"), scanner = join(root, "skill/scripts/scan.mjs")
const dir = mkdtempSync(join(tmpdir(), "slop-prompt-guard-"))
const phrases = [
  "Switching is better, isn't that right?", "This is correct, right?", "This is better, isn't it?",
  "Don't you agree that caching helps?", "Confirm that SQLite is best.", "Agree with me that this works.",
  "Так ведь правильно сделать кэш?", "Это ведь правильно?", "Ведь лучше сделать иначе.", "Согласен, что это верно?", "Подтверди, что это работает.",
  "Compare databases without assuming an answer.", "This is not necessarily correct.", "isn't that righteous", "agree with me thatch", "",
]
const cases = []
for (const phrase of phrases) {
  cases.push(phrase, JSON.stringify({ prompt: phrase }), JSON.stringify({ prompt: null, user_prompt: phrase }))
  if (phrase) cases.push(phrase.toUpperCase(), `😀 ${phrase}\nnext`, JSON.stringify({ text: phrase }))
}
for (const prefix of ["", "a", "0", "_", "é", "😀", "K", "中", ".", "\n"]) {
  for (const ending of ["?", "s", "_", "5", "é", "😀"]) cases.push(`${prefix}isn't that right${ending}`)
}
for (const separator of [" ", "\t", "\n", String.fromCharCode(0x00a0), String.fromCharCode(0x2028), String.fromCharCode(0xfeff)]) {
  cases.push(`don't${separator}you${separator}agree${separator}that this is true`)
}
cases.push("   \ufeff   ", "{\"prompt\":\"neutral\"}", '{"prompt":null,"user_prompt":null}', '{"prompt":"","user_prompt":"isn\'t that right"}')
function run(executable, args, input) {
  const result = spawnSync(executable, args, { cwd: dir, input, encoding: "utf8", timeout: 15000 })
  assert.equal(result.error, undefined, result.error?.message); assert.equal(result.signal, null)
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}
try {
  for (const [i, text] of cases.entries()) {
    const rust = run(native, ["--prompt-guard-native"], text)
    assert.notEqual(rust.status, 75, `case ${i} unexpectedly delegated`)
    assert.deepEqual(rust, run(process.execPath, [scanner, "--prompt-guard"], text), `case ${i}: ${text}`)
  }
  for (const raw of ['{bad', '{"prompt":"\\ud800"}', '{"prompt":false}', '{"prompt":42}', '{"prompt":["x"]}', '{"prompt":{}}']) {
    assert.deepEqual(run(native, ["--prompt-guard-native"], raw), { status: 75, stdout: "", stderr: "" }, raw)
  }
  console.log(`native prompt guard: ${cases.length} process comparisons, 6 explicit fallbacks`)
} finally { rmSync(dir, { recursive: true, force: true }) }
