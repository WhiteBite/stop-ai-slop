#!/usr/bin/env node
import { fileURLToPath } from "node:url"
import { RULES } from "../src/rules.mjs"
import { HARNESS_RULES } from "../src/runtime/harness-rules.mjs"
import { setLang } from "../src/runtime/i18n.mjs"
import { explainText } from "../src/runtime/report.mjs"
import { runGenerator } from "../lib/run-generator.mjs"

const target = fileURLToPath(new URL("../../../tests/oracle/v2-explain.tsv", import.meta.url))
const hex = (s) => Buffer.from(s, "utf8").toString("hex") || "-"
const rows = ["# rule\tlanguage\toutput(hex)"]
for (const lang of ["en", "ru"]) {
  setLang(lang)
  for (const rule of [...RULES, ...HARNESS_RULES]) {
    if (rule.experimental === true) continue
    rows.push([rule.id, lang, hex(explainText(rule.id))].join("\t"))
  }
}
const content = rows.join("\n") + "\n"
runGenerator({ name: "gen-explain-fixtures", target, content })
