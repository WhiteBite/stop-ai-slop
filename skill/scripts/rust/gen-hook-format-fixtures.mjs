#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { RULES } from "../src/rules.mjs"
import { HARNESS_RULES } from "../src/runtime/harness-rules.mjs"
import { setLang } from "../src/runtime/i18n.mjs"
import { formatFindings } from "../src/gate/gate.mjs"
import { formatLoopBanner } from "../src/gate/spinner.mjs"

const target = fileURLToPath(new URL("../../../tests/oracle/v2-hook-format.json", import.meta.url))
const cases = []
for (const rule of [...RULES, ...HARNESS_RULES]) {
  if (rule.experimental === true) continue
  cases.push({ name: rule.id, file: "src/ёж.ts", patch: false, findings: [{ rule: rule.id, severity: rule.severity, lineNo: 4, lines: ["  // hello\tworld  "] }] })
}
cases.push(
  { name: "empty", file: "file.ts", patch: false, findings: [] },
  { name: "unknown-patch-multiple", file: "a b.ts", patch: true, findings: [
    { rule: "unknown", severity: "error", lineNo: 1, lines: [String.fromCodePoint(0x202e) + "\talpha\n beta", "two", "three", "ignored"] },
    { rule: "integrity/empty-catch", severity: "error", lineNo: 3, lines: ["x".repeat(76) + "😀" + "x".repeat(20)] },
  ] },
  { name: "split-utf16", file: "x.ts", patch: false, findings: [{ rule: "invisible-char", severity: "error", lineNo: 7, lines: ["x".repeat(76) + "😀" + "z".repeat(9)] }] },
)
for (const item of cases) {
  item.expected = {}
  for (const lang of ["en", "ru"]) {
    setLang(lang)
    const violations = item.findings.map((f) => ({ ...f, lineNo: item.patch ? null : f.lineNo }))
    // Node writes UTF-8 to stderr, replacing unpaired UTF-16 surrogates.
    item.expected[lang] = Buffer.from(formatFindings(item.file, violations, "slop-gate")).toString("utf8")
  }
}
const banners = []
for (const lang of ["en", "ru"]) {
  setLang(lang)
  for (const [file, rules, count] of [["src/ёж.ts", ["a", "integrity/empty-catch"], 3], ["a b.ts", [], 10]]) {
    banners.push({ lang, file, rules, count, expected: formatLoopBanner(file, rules, count) })
  }
}
const content = JSON.stringify({ cases, banners }) + "\n"
if (process.argv[2] === "--write") { writeFileSync(target, content); console.log(`gen-hook-format: wrote ${cases.length} cases and ${banners.length} banners`) }
else if (process.argv[2] === "--check") {
  if (readFileSync(target, "utf8") !== content) { console.error("gen-hook-format: out of sync"); process.exitCode = 1 }
  else console.log("gen-hook-format: in sync")
} else { console.error("usage: gen-hook-format-fixtures.mjs --write | --check"); process.exitCode = 2 }
