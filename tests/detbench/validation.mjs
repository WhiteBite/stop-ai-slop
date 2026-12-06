#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { validJsonUnicodeEscapes } from "../../skill/scripts/src/runtime/unicode-strings.mjs"

const cli = resolve("skill/scripts/scan.mjs"), dir = mkdtempSync(join(tmpdir(), "slop-detbench-validation-")), path = join(dir, "corpus.json")
const positive = { file: "x.ts", rule: "multi-line-comment", lines: ["// one", "// two"] }
const controls = [0x1b, 0x202e].map((value) => String.fromCharCode(value))
const miss = { file: `bad${controls[0]}[31m${controls[1]}file.ts`, rule: "multi-line-comment", lines: ["const x = 1"] }
const env = { ...process.env, STOP_AI_SLOP_DETBENCH: path, STOP_AI_SLOP_LANG: "en" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "NODE_OPTIONS", "NODE_PATH"]) delete env[key]
function run(input) {
  if (input !== null) writeFileSync(path, input)
  const result = spawnSync(process.execPath, [cli, "--detbench"], { cwd: dir, env, encoding: "utf8", timeout: 30000 })
  assert.equal(result.error, undefined, result.error?.message)
  return result
}
try {
  for (const value of [String.fromCharCode(0xd800), String.fromCharCode(0xdc00), String.fromCharCode(0xd800, 0xd800, 0xdc00), String.fromCharCode(0xdc00, 0xd800)]) assert.equal(validJsonUnicodeEscapes(JSON.stringify(value)), false)
  for (const value of ["😀", "\\ud800", "quoted \" \\ path", String.fromCharCode(0xd800, 0xdc00)]) assert.equal(validJsonUnicodeEscapes(JSON.stringify(value)), true)
  assert.equal(validJsonUnicodeEscapes('"\\ud800\\udc00"'), true, "escaped surrogate pair")
  const unicode = { ...positive, file: "emoji-😀.ts", lines: ["// 😀 first", "// 😀 second"] }
  assert.equal(run(JSON.stringify([unicode])).status, 0, "well-formed surrogate pairs must remain accepted")
  let out = run(JSON.stringify([positive, miss])); assert.equal(out.status, 1); assert.match(out.stdout, /recall 1\/2/)
  assert.ok(controls.every((control) => !out.stderr.includes(control))); assert.match(out.stderr, /bad/)
  const invalidUtf8 = Buffer.concat([Buffer.from('[{"file":"x.ts","rule":"multi-line-comment","lines":["'), Buffer.from([0xff]), Buffer.from('"]}]')])
  const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify([positive]))])
  const loneSurrogate = JSON.stringify([{ ...positive, lines: [String.fromCharCode(0xd800)] }])
  const maskedSurrogate = `[{"extra":"\\ud800","extra":"ok",${JSON.stringify(positive).slice(1)}]`
  const validEscapedLiteral = [{ ...positive, extra: "\\ud800" }]
  assert.equal(run(JSON.stringify(validEscapedLiteral)).status, 0, "escaped backslash is literal")
  const loneInExtraField = JSON.stringify([{ ...positive, extra: String.fromCharCode(0xdc00) }])
  const invalids = ["[]", "{}", "{", "[null]", invalidUtf8, bom, loneSurrogate, loneInExtraField, maskedSurrogate, JSON.stringify([positive, { ...positive, rule: "not-a-rule" }]), JSON.stringify([{ ...positive, file: "x.unknown-extension" }]), JSON.stringify([{ ...positive, lines: [5] }]), JSON.stringify(Array(20001).fill(positive)), " ".repeat(8 * 1024 * 1024 + 1)]
  for (const invalid of invalids) {
    out = run(invalid); assert.equal(out.status, 2, String(invalid).slice(0, 100)); assert.equal(out.stdout, "")
    assert.doesNotMatch(out.stderr, /TypeError/); assert.ok(!out.stderr.includes(controls[0]))
  }
  rmSync(path)
  assert.equal(run(null).status, 2, "an explicitly selected missing corpus must fail")
  const defaultEnv = { ...env }; delete defaultEnv.STOP_AI_SLOP_DETBENCH
  const defaultMissing = spawnSync(process.execPath, [cli, "--detbench"], { cwd: dir, env: defaultEnv, encoding: "utf8", timeout: 30000 })
  assert.equal(defaultMissing.status, 0, "legacy Node behavior for absent default corpus")
  const folder = spawnSync(process.execPath, [cli, "--detbench"], { cwd: dir, env: { ...env, STOP_AI_SLOP_DETBENCH: dir }, encoding: "utf8", timeout: 30000 })
  assert.equal(folder.status, 2); assert.equal(folder.stdout, "")
  console.log("Node detbench: malformed, unknown, oversized, missing and terminal control cases passed")
} finally { rmSync(dir, { recursive: true, force: true }) }
