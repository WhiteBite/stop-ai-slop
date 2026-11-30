#!/usr/bin/env node
import { createHash } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { RULES } from "../src/rules.mjs"
import { HARNESS_RULES } from "../src/runtime/harness-rules.mjs"
import { setLang } from "../src/runtime/i18n.mjs"
import { toRdjson, toSarif, toAgentFormat, findingsToText } from "../src/runtime/report.mjs"

const target = fileURLToPath(new URL("../../../tests/oracle/v2-format-catalog.tsv", import.meta.url))
const sha = (s) => createHash("sha256").update(s).digest("hex")
function generate() {
  const rows = ["# rule\tseverity\tformat\tlanguage\tsha256(output)"]
  for (const rule of [...RULES, ...HARNESS_RULES]) {
    const findings = [{ rel: "src/ёж a.ts", lineNo: 4, rule: rule.id, severity: rule.severity, lines: ["line"], reason: "context" }]
    for (const [format, text] of [["json", toRdjson(findings)], ["sarif", JSON.stringify(JSON.parse(toSarif(findings)))]]) rows.push([rule.id, rule.severity, format, "-", sha(text)].join("\t"))
    for (const lang of ["en", "ru"]) {
      setLang(lang)
      for (const [format, text] of [["text", findingsToText(findings, false, false)], ["agent", toAgentFormat(findings)], ["terse", toAgentFormat(findings, { terse: true })]]) rows.push([rule.id, rule.severity, format, lang, sha(text)].join("\t"))
    }
  }
  return rows.join("\n") + "\n"
}
const content = generate()
if (process.argv[2] === "--write") { writeFileSync(target, content); console.log("gen-format-catalog: wrote fixtures") }
else if (process.argv[2] === "--check") {
  if (readFileSync(target, "utf8") !== content) { console.error("gen-format-catalog: out of sync"); process.exitCode = 1 }
  else console.log("gen-format-catalog: in sync")
} else { console.error("usage: gen-format-catalog.mjs --write | --check"); process.exitCode = 2 }
