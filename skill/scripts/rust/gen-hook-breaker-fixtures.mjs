#!/usr/bin/env node
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { recordBlock, recordPass } from "../src/gate/spinner.mjs"
const now = 1700000000000
const cases = [
  { name: "three-blocks-pass", steps: [{ kind: "block", rules: ["b", "a", "a"] }, { kind: "block", rules: ["a", "b"] }, { kind: "block", rules: ["b", "a"] }, { kind: "pass" }, { kind: "block", rules: ["a", "b"] }] },
  { name: "expiry", steps: [{ kind: "block", rules: ["x"] }, { kind: "block", rules: ["x"], time: 600001 }] },
  { name: "exact-ttl", steps: [{ kind: "block", rules: ["x"] }, { kind: "block", rules: ["x"], time: 600000 }] },
  { name: "different-rules", steps: [{ kind: "block", rules: ["x"] }, { kind: "block", rules: ["y"] }, { kind: "pass" }] },
  { name: "corrupt-state", raw: "{bad", steps: [{ kind: "block", rules: ["x"] }] },
  { name: "array-state", raw: "[]", steps: [{ kind: "block", rules: ["x"] }] },
  { name: "pass-with-no-state", steps: [{ kind: "pass" }] },
  { name: "unicode-order", steps: [{ kind: "block", rules: ["z", "😀", "a", "😀"] }, { kind: "block", rules: ["😀", "a", "z"] }] },
  { name: "pass-preserves-foreign", initial: { "<FILE>::x": { count: 2, ts: now, file: "<FILE>" }, "other::y": { count: 1, ts: now, file: "other" } }, steps: [{ kind: "pass" }] },
  { name: "mixed-invalid-and-expired", initial: { "old::x": { count: 1, ts: now - 600001, file: "old" }, invalid: { count: "bad", ts: now }, "other::y": { count: 5, ts: now, file: "other" } }, steps: [{ kind: "block", rules: ["x"] }] },
  { name: "cap-200", initial: Object.fromEntries(Array.from({ length: 205 }, (_, i) => [`other${i}::a`, { count: 1, ts: now - i, file: `other${i}` }])), steps: [{ kind: "block", rules: ["x"] }] },
]
const dir = mkdtempSync(join(tmpdir(), "slop-breaker-fixtures-"))
const statePath = join(dir, "state.json")
const file = join(dir, "src", "file.ts")
try {
  for (const c of cases) {
    rmSync(statePath, { force: true })
    if (c.raw) writeFileSync(statePath, c.raw)
    if (c.initial) {
      const initial = Object.fromEntries(Object.entries(c.initial).map(([k, v]) => [k.replaceAll("<FILE>", file), { ...v, file: typeof v.file === "string" ? v.file.replaceAll("<FILE>", file) : v.file }]))
      writeFileSync(statePath, JSON.stringify(initial))
    }
    c.expected = []
    for (const step of c.steps) {
      const opts = { statePath, now: now + (step.time ?? 0) }
      let result = null
      if (step.kind === "block") { const v = recordBlock(file, step.rules, opts); result = { count: v.count, tripped: v.tripped } }
      else recordPass(file, opts)
      let state = null
      if (existsSync(statePath)) {
        try { state = JSON.parse(readFileSync(statePath, "utf8")) } catch { state = null }
      }
      const normalized = state === null ? null : JSON.parse(JSON.stringify(state).replaceAll(file.replaceAll("\\", "/"), "<FILE>").replaceAll(file.replaceAll("\\", "\\\\"), "<FILE>"))
      c.expected.push({ result, state: normalized })
    }
  }
} finally { rmSync(dir, { recursive: true, force: true }) }
const fileOut = new URL("../../../tests/oracle/v2-hook-breaker.json", import.meta.url)
const data = JSON.stringify({ generator: "gen-hook-breaker-fixtures.mjs", now, cases }) + "\n"
if (process.argv[2] === "--write") { writeFileSync(fileOut, data); console.log(`hook breaker: wrote ${cases.length} scenarios`) }
else if (readFileSync(fileOut, "utf8") !== data) { console.error("hook breaker: fixtures out of sync"); process.exitCode = 1 }
else console.log(`hook breaker: ${cases.length} scenarios in sync`)
