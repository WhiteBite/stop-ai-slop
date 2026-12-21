#!/usr/bin/env node
import { fileURLToPath } from "node:url"
import { setLang } from "../src/runtime/i18n.mjs"
import { toRdjson, toSarif, toAgentFormat, findingsToText } from "../src/runtime/report.mjs"
import { runGenerator } from "../lib/run-generator.mjs"

const target = fileURLToPath(new URL("../../../tests/oracle/v2-format.tsv", import.meta.url))
const hex = (s) => Buffer.from(s, "utf8").toString("hex") || "-"
const c = (...values) => String.fromCodePoint(...values)
const sample = [
  { rel: "src/a b.ts", lineNo: 3, rule: "changelog-marker", severity: "error", lines: ["// was x, now y"], reason: `bad\n${c(0x202e)} detail` },
  { rel: "src/c.ts", lineNo: 1, rule: "multi-line-comment", severity: "error", lines: ["// a", "// b"] },
  { rel: "src/a b.ts", lineNo: 3, rule: "vend/generic-todo", severity: "warning", lines: ["// TODO"] },
  { rel: "src/ёж.ts", lineNo: 5, rule: "integrity/empty-catch", severity: "error", lines: [], reason: "catch {}", fixHint: "rethrow it", related: [{ rel: "src/a b.ts", lineNo: 3, message: "source" }], picture: "A -> B" },
  { rel: "c:\\w\\foo.ts", lineNo: 2, rule: "unknown/custom", severity: "warning", lines: ["raw"] },
  { rel: "z.ts", lineNo: 7, rule: "ui/wcag-contrast", severity: "error", lines: ["color"], reason: "a".repeat(83) },
  { rel: "zz.ts", lineNo: 8, rule: "integrity/stub-todo", severity: "error", lines: [], reason: "a".repeat(76) + "😀abc", fixHint: "b".repeat(66) + "😀xyz" },
]
const prose = [
  { rel: "README.md", lineNo: 7, rule: "prose/chat-artifact", severity: "error", lines: ["As an AI language model, I cannot guarantee this configuration."], reason: "en-as-ai-model: As an AI language model" },
  { rel: "README.md", lineNo: 5, rule: "prose/ai-fingerprint", severity: "error", lines: ["See https://example.com/?utm_source=chatgpt.com."], reason: "ai-referrer-url: utm_source=chatgpt.com" },
  { rel: "guide.rst", lineNo: 9, rule: "prose/ai-fingerprint", severity: "error", lines: ["See [install](https://example.com) in plain text."], reason: "markdown link residue in reStructuredText file" },
  { rel: "README.md", lineNo: 3, rule: "prose/ai-rhetoric", severity: "warning", lines: ["It is worth noting that cache invalidation happens after writes."], reason: "throat-clearing: It is worth noting that" },
]
const cases = [["empty", []], ["sample", sample], ["warnings", [sample[2], sample[4]]], ["prose", prose]]
function generate() {
  const rows = ["# name\tformat\tlanguage\toptions\thex(Node output)"]
  for (const [name, findings] of cases) {
    setLang("en")
    rows.push([name, "json", "-", "-", hex(toRdjson(findings))].join("\t"))
    rows.push([name, "sarif", "-", "-", hex(JSON.stringify(JSON.parse(toSarif(findings))))].join("\t"))
    for (const lang of ["en", "ru"]) for (const strict of [false, true]) {
      setLang(lang)
      const options = strict ? "strict" : "normal"
      rows.push([name, "text", lang, options, hex(findingsToText(findings, strict, false))].join("\t"))
      for (const terse of [false, true]) rows.push([name, "agent", lang, `${options}-${terse ? "terse" : "full"}`, hex(toAgentFormat(findings, { strict, terse }))].join("\t"))
    }
  }
  return rows.join("\n") + "\n"
}
const content = generate()
runGenerator({ name: "gen-format-fixtures", target, content })
