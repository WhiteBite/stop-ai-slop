#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
const root = fileURLToPath(new URL("../..", import.meta.url)), native = resolve(process.argv[2] ?? "target/debug/stop-ai-slop")
const dir = realpathSync(mkdtempSync(join(tmpdir(), "slop-native-detbench-"))), corpus = join(dir, "corpus.json")
function run(input, args = ["--detbench"]) {
  if (input !== null) writeFileSync(corpus, input)
  const out = spawnSync(native, args, { cwd: dir, env: { ...process.env, STOP_AI_SLOP_DETBENCH: corpus }, encoding: "utf8", timeout: 30000 })
  assert.equal(out.error, undefined, out.error?.message); assert.equal(out.signal, null)
  return out
}
try {
  const real = spawnSync(native, ["--detbench"], { cwd: dir, env: { ...process.env, STOP_AI_SLOP_DETBENCH: join(root, "detbench-corpus.json") }, encoding: "utf8", timeout: 30000 })
  const total = JSON.parse(readFileSync(join(root, "detbench-corpus.json"), "utf8")).length
  assert.ok(total > 0); assert.equal(real.status, 0, real.stderr); assert.ok(real.stdout.includes(`${total}/${total} cases passed`))
  const positive = { file: "x.ts", rule: "multi-line-comment", lines: ["// alpha beta", "// gamma delta"] }
  const miss = { file: "x.ts", rule: "multi-line-comment", lines: ["const x = 1"] }
  const both = run(JSON.stringify([positive, miss]))
  assert.equal(both.status, 1); assert.match(both.stdout, /1\/2 cases passed/); assert.match(both.stderr, /detbench miss/)
  const controls = [0x1b, 0x202e].map((value) => String.fromCharCode(value))
  const unsafePath = { ...miss, file: `unsafe${controls[0]}[31m${controls[1]}name.ts` }
  const escaped = run(JSON.stringify([unsafePath]))
  assert.equal(escaped.status, 1); assert.ok(controls.every((control) => !escaped.stderr.includes(control))); assert.match(escaped.stderr, /unsafe/)
  const invalidUtf8 = Buffer.concat([Buffer.from('[{"file":"x.ts","rule":"multi-line-comment","lines":["'), Buffer.from([0xff]), Buffer.from('"]}]')])
  const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify([positive]))])
  const loneSurrogate = JSON.stringify([{ ...positive, lines: [String.fromCharCode(0xd800)] }])
  const maskedSurrogate = `[{"extra":"\\ud800","extra":"ok",${JSON.stringify(positive).slice(1)}]`
  const validEscapedLiteral = [{ ...positive, extra: "\\ud800" }]
  assert.equal(run(JSON.stringify(validEscapedLiteral)).status, 0, "escaped backslash is literal")
  const loneInExtraField = JSON.stringify([{ ...positive, extra: String.fromCharCode(0xdc00) }])
  const unicode = { ...positive, file: "emoji-😀.ts", lines: ["// 😀 first", "// 😀 second"] }
  assert.equal(run(JSON.stringify([unicode])).status, 0)
  for (const invalid of ["[]", "{}", "{", invalidUtf8, bom, loneSurrogate, loneInExtraField, maskedSurrogate, JSON.stringify([{ file: "x.ts", rule: "x", lines: [5] }]), JSON.stringify([positive, { file: "x.ts", rule: "unknown-rule", lines: ["// x"] }]), JSON.stringify([{ file: "unknown.not-a-profile", rule: "multi-line-comment", lines: ["// x"] }]), JSON.stringify(Array(20001).fill(positive)), " ".repeat(8 * 1024 * 1024 + 1)]) {
    const out = run(invalid); assert.equal(out.status, 2); assert.equal(out.stdout, "")
  }
  rmSync(corpus); assert.equal(run(null).status, 2)
  const folder = spawnSync(native, ["--detbench"], { cwd: dir, env: { ...process.env, STOP_AI_SLOP_DETBENCH: dir }, encoding: "utf8", timeout: 30000 })
  assert.equal(folder.status, 2); assert.equal(folder.stdout, "")
  if (process.platform !== "win32") {
    writeFileSync(corpus, JSON.stringify([positive]))
    const link = join(dir, "link.json"); symlinkSync(corpus, link)
    const symlinkResult = spawnSync(native, ["--detbench"], { cwd: dir, env: { ...process.env, STOP_AI_SLOP_DETBENCH: link }, encoding: "utf8", timeout: 5000 })
    assert.equal(symlinkResult.error, undefined, symlinkResult.error?.message); assert.equal(symlinkResult.status, 2, symlinkResult.stderr)
    const hard = join(dir, "hard.json"); linkSync(corpus, hard)
    const hardResult = spawnSync(native, ["--detbench"], { cwd: dir, env: { ...process.env, STOP_AI_SLOP_DETBENCH: hard }, encoding: "utf8", timeout: 5000 })
    assert.equal(hardResult.status, 2); assert.equal(readFileSync(corpus, "utf8"), JSON.stringify([positive])); rmSync(hard)
    const inner = join(dir, "inner"); mkdirSync(inner); writeFileSync(join(inner, "corpus.json"), JSON.stringify([positive]))
    const parent = join(dir, "linked-parent"); symlinkSync(inner, parent)
    const parentResult = spawnSync(native, ["--detbench"], { cwd: dir, env: { ...process.env, STOP_AI_SLOP_DETBENCH: join(parent, "corpus.json") }, encoding: "utf8", timeout: 5000 })
    assert.equal(parentResult.status, 2)
    const fifo = join(dir, "static.fifo")
    if (spawnSync("mkfifo", [fifo], { timeout: 5000 }).status === 0) {
      const fifoResult = spawnSync(native, ["--detbench"], { cwd: dir, env: { ...process.env, STOP_AI_SLOP_DETBENCH: fifo }, encoding: "utf8", timeout: 5000 })
      assert.equal(fifoResult.error, undefined, fifoResult.error?.message); assert.equal(fifoResult.status, 2)
    }
  }
  for (const args of [["--detbench", "--fix"], ["--fix", "--detbench"], ["--detbench", "--baseline-write"], ["--detbench", "--staged"], ["--detbench", "--harness"]]) assert.equal(run("[]", args).status, 2, args.join(" "))
  console.log(`native detbench: shared ${total}-case corpus, misses, invalid inputs and option guards passed`)
} finally { rmSync(dir, { recursive: true, force: true }) }
