#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { RULES } from "../src/rules.mjs"
import { HARNESS_RULES } from "../src/runtime/harness-rules.mjs"
import { setLang } from "../src/runtime/i18n.mjs"
import { explainText } from "../src/runtime/report.mjs"

const target = fileURLToPath(new URL("../../../tests/oracle/v2-explain.tsv", import.meta.url))
const hex = (s) => Buffer.from(s, "utf8").toString("hex") || "-"
const rows = ["# rule\tlanguage\toutput(hex)"]
for (const lang of ["en", "ru"]) {
  setLang(lang)
  for (const rule of [...RULES, ...HARNESS_RULES]) rows.push([rule.id, lang, hex(explainText(rule.id))].join("\t"))
}
const content = rows.join("\n") + "\n"
if (process.argv[2] === "--write") { writeFileSync(target, content); console.log("gen-explain-fixtures: wrote fixtures") }
else if (process.argv[2] === "--check") {
  if (readFileSync(target, "utf8") !== content) { console.error("gen-explain-fixtures: out of sync"); process.exitCode = 1 }
  else console.log("gen-explain-fixtures: in sync")
} else { console.error("usage: gen-explain-fixtures.mjs --write | --check"); process.exitCode = 2 }
