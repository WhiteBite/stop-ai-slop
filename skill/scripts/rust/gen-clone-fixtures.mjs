#!/usr/bin/env node
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { computeCloneMetrics } from "../src/clone/checks.mjs"
import { WORKSPACE_CASES } from "../gen-oracle.mjs"

const target = fileURLToPath(new URL("../../../tests/oracle/v2-clones.json", import.meta.url))
const base = [
  "export function retry(attempts: number, base: number) {",
  "  const count = Math.max(1, Math.min(attempts, 10))",
  "  let total = 0",
  "  for (let i = 0; i < count; i++) {",
  "    const backoff = base * Math.pow(2, i)",
  "    const jitter = (backoff * ((i * 37) % 100)) / 1000",
  "    total += Math.round(backoff + jitter)",
  "  }",
  "  if (total > 60000) return 60000",
  "  return total",
  "}",
].join("\n") + "\n"
const renamed = base.replaceAll("retry", "calculate").replaceAll("attempts", "tries").replaceAll("base", "delay").replaceAll("count", "limit").replaceAll("total", "sum").replaceAll("backoff", "time").replaceAll("jitter", "noise").replaceAll("60000", "42")
const drift = base.replace("total += Math.round(backoff + jitter)", "total -= Math.round(backoff + jitter)")
const fixtures = [
  ...WORKSPACE_CASES.filter((c) => c.mode === "clones").map(({ name, files }) => ({ name, files })),
  { name: "renamed", files: { "src/a.ts": base, "src/b.ts": renamed } },
  { name: "near", files: { "src/a.ts": base, "src/b.ts": drift }, near: true },
  { name: "near-far", files: { "src/a.ts": base, "src/b.ts": drift.replace("Math.min", "Math.max").replace("return total", "throw total") }, near: true },
  { name: "same-file", files: { "src/a.ts": base + "\n" + renamed } },
  { name: "tests-excluded", files: { "src/a.ts": base, "src/a.test.ts": base } },
  { name: "boilerplate-clean", files: { "a.ts": Array(14).fill("import { x } from 'pkg'").join("\n"), "b.ts": Array(14).fill("import { y } from 'pkg'").join("\n") } },
  { name: "near-duplicates-and-exact", files: { "src/a.ts": base, "src/b.ts": base, "src/c.ts": drift }, near: true },
  { name: "reversed-utf", files: { "src/Я.ts": base.replaceAll("retry", "🚀"), "src/😀.ts": base.replaceAll("retry", "🦉") } },
  { name: "python", files: { "src/a.py": "def calc(n):\n    total = 0\n    for i in range(n):\n        total += i\n    if total > n:\n        return total\n    return n\n", "src/b.py": "def run(x):\n    value = 3\n    for i in range(x):\n        value += i\n    if value > x:\n        return value\n    return x\n" }, min: 4 },
]
for (const min of [4, 6, 8, 10]) {
  for (const [label, variant] of [
    ["same", base],
    ["renamed", renamed],
    ["drift", drift],
    ["literal", base.replaceAll("60000", "0").replaceAll("37", "16")],
    ["commented", base.replace("  let total = 0", "  // explanation\n  let total = 0")],
    ["operator", base.replace("total +=", "total *=")],
    ["crlf", base.replaceAll("\n", "\r\n")],
  ]) fixtures.push({ name: `matrix-${min}-${label}`, files: { "a.ts": base, "b.ts": variant }, min, near: true })
}
const cases = []
for (const c of fixtures) for (const changed of [null, ["src/a.ts"], ["src/b.ts"], ["other.ts"]]) {
  const dir = mkdtempSync(join(tmpdir(), "slop-clone-oracle-"))
  try {
    for (const [rel, text] of Object.entries(c.files)) { const path = join(dir, rel); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text) }
    const opts = { minLines: c.min ?? 10, detectDrift: c.near ?? false, changedFiles: changed === null ? null : new Set(changed) }
    const m = computeCloneMetrics(["."], dir, opts)
    cases.push({ ...c, changed, expected: { findings: m.findings, nearFindings: m.nearFindings, totalSloc: m.totalSloc, duplicatedSloc: m.duplicatedSloc, cloneDensityPct: m.cloneDensityPct } })
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
const content = JSON.stringify(cases, null, 2) + "\n"
if (process.argv[2] === "--write") { writeFileSync(target, content); console.log("gen-clone-fixtures: wrote fixtures") }
else if (process.argv[2] === "--check") {
  if (readFileSync(target, "utf8") !== content) { console.error("gen-clone-fixtures: out of sync"); process.exitCode = 1 }
  else console.log("gen-clone-fixtures: in sync")
} else { console.error("usage: gen-clone-fixtures.mjs --write | --check"); process.exitCode = 2 }
