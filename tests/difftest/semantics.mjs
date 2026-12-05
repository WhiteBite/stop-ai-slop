#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { comparePureFunctions } from "../../skill/scripts/src/layers/verify/difftest.mjs"

const dir = mkdtempSync(join(tmpdir(), "slop-difftest-")), cli = resolve("skill/scripts/scan.mjs")
function check(oldSource, newSource, cases) {
  writeFileSync(join(dir, "old.mjs"), `export const f = ${oldSource}\n`)
  writeFileSync(join(dir, "new.mjs"), `export const f = ${newSource}\n`)
  writeFileSync(join(dir, "cases.json"), JSON.stringify(cases))
  const out = spawnSync(process.execPath, [cli, "--diff-test", "--old", "old.mjs#f", "--new", "new.mjs#f", "--cases", "cases.json"], { cwd: dir, encoding: "utf8", timeout: 10000 })
  assert.equal(out.error, undefined, out.error?.message); return out
}
try {
  assert.equal(check("x => x + 1", "x => x + 1", [[1], [2]]).status, 0)
  const divergence = check("x => x + 1", "x => x + 2", [[1]])
  assert.equal(divergence.status, 1); assert.match(divergence.stdout, /diff-divergence/)
  for (const [oldFn, newFn] of [["async x => x", "async x => x + 1"], ["x => Promise.reject(new Error('fail'))", "x => x"], ["x => { x.push(1); return Promise.reject(Error('fail')) }", "x => x"], ["x => { x.push(1); return x.length }", "x => x.length"]]) {
    const out = check(oldFn, newFn, [[[0]]]); assert.equal(out.status, 2, out.stderr); assert.match(out.stderr, /async results are unsupported|mutated its input/)
  }
  const thrown = check("() => { throw Error('first') }", "() => { throw Error('second') }", [[]]); assert.equal(thrown.status, 1)
  const cycle = () => { const x = {}; x.self = x; return x }
  assert.equal(comparePureFunctions(cycle, cycle, [[]]).length, 0)
  assert.equal(comparePureFunctions(() => 1n, () => 2n, [[]]).length, 1)
  assert.equal(comparePureFunctions(() => undefined, () => 2, [[]]).length, 1)
  assert.throws(() => comparePureFunctions(() => 1, () => 1, [[() => 1]]), /cannot be cloned/)
  console.log("diff-test: independent inputs, mutation/async refusal and robust divergence descriptions passed")
} finally { rmSync(dir, { recursive: true, force: true }) }
