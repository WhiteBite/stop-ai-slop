#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { checkIntegrityDiff } from "../src/integrity/checks.mjs"
import { INTEGRITY_DIFF_CASES } from "../gen-oracle.mjs"
import { fingerprint } from "../src/baseline.mjs"

const target = fileURLToPath(new URL("../../../tests/oracle/v2-integrity-diff.tsv", import.meta.url))
const hex = (s) => Buffer.from(s, "utf8").toString("hex") || "-"
function change(file, removed, added, isNew = false) {
  return [`diff --git a/${file} b/${file}`, `--- ${isNew ? "/dev/null" : `a/${file}`}`, `+++ b/${file}`, "@@ -1,1 +1,1 @@", ...removed.map((s) => `-${s}`), ...added.map((s) => `+${s}`)].join("\n")
}
const cases = INTEGRITY_DIFF_CASES.map((c) => c.diff)
for (const file of ["src/a.ts", "tests/a.test.ts", ".stop-ai-slop.yaml", "stop-ai-slop.baseline.txt", "AGENTS.md"]) {
  for (const old of ["expect(x).toBe(1)", "// expect(x).toBe(1)", "# required guardrail", "old code"]) {
    for (const add of ["expect(true).toBe(true)", "// expect(x).toBe(1)", "const x = 1", "// @ts-ignore", ""]) {
      cases.push(change(file, [old], [add]) + "\n" + change("src/b.ts", ["const y=1"], ["const y=2"]))
    }
  }
}
cases.push(
  change("tests/x.test.ts", [], ["expect(true).toBe(true)"], true),
  ["a", "b", "c", "d"].map((x) => change(`src/${x}.ts`, ["const x=1;"], ["const x = 1"])).join("\n"),
  change("src/x.ts", ["x()"], ["catch (e) {}"]),
)
const rows = ["# diff(hex)\tline~rule~severity~reason(hex)~fingerprint~path(hex)"]
for (const diff of cases) {
  const findings = checkIntegrityDiff(diff, null)
  const result = findings.map((f) => [f.lineNo, f.rule, f.severity, hex(f.reason ?? ""), fingerprint(f), hex(f.rel)].join("~")).join(";") || "-"
  rows.push([hex(diff), result].join("\t"))
}
const content = rows.join("\n") + "\n"
if (process.argv[2] === "--write") { writeFileSync(target, content); console.log("gen-integrity-diff-fixtures: wrote fixtures") }
else if (process.argv[2] === "--check") {
  if (readFileSync(target, "utf8") !== content) { console.error("gen-integrity-diff-fixtures: out of sync"); process.exitCode = 1 }
  else console.log("gen-integrity-diff-fixtures: in sync")
} else { console.error("usage: gen-integrity-diff-fixtures.mjs --write | --check"); process.exitCode = 2 }
