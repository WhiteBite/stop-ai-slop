#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { checkProseText } from "../src/layers/prose/checks.mjs"
import { fingerprint } from "../src/baseline.mjs"

const target = fileURLToPath(new URL("../../../tests/oracle/v2-prose.tsv", import.meta.url))
const hex = (s) => Buffer.from(s, "utf8").toString("hex") || "-"
const samples = [
  "This parser was refactored to replace the legacy lexer.",
  "Previously used instead of the old lexer.",
  "No longer relies on the old parser.",
  "It is worth noting that this is reliable.",
  "It's not just fast — it's reliable.",
  "Not only does it parse safely, it also validates.",
  "Studies have shown that it works.",
  "Only time will tell.",
  "Стоит отметить, что данный модуль работает стабильно.",
  "Это не просто сервер — это инфраструктура.",
  "Ранее использовалось вместо старого кода.",
  "[describe changes]", "TODO: fill PR", "This PR makes various improvements.",
  "All tests pass.", "All tests pass. Run `npm test`.",
  '`It is worth noting that` remains a quoted example.',
  '"It is worth noting that" is a quotation.',
  "«Стоит отметить, что данный» — пример.",
  "https://example.org/was-refactored-to-replace",
  "<!-- It is worth noting that -->",
  "---\ntitle: It is worth noting that\n---\nclean",
  "```md\nIt is worth noting that\n```\nclean",
  "~~~\nIt is worth noting that\n```\nIt is worth noting that\n~~~",
  "- **Fast**: seamless experience\n- **Safe**: robust execution\n- **Clear**: plain result\n- **Easy**: simple use",
  "- **Fast**: seamless `code`\n- **Safe**: robust execution\n- **Clear**: plain result\n- **Easy**: simple use",
  "<!-- slop-allow: prose/ai-rhetoric -->\nIt is worth noting that\nIt is worth noting that",
  "<!-- stop-ai-slop-ignore-file prose/ai-rhetoric -->\nIt is worth noting that",
  "<!-- stop-ai-slop-ignore-line --> It is worth noting that",
  "Nothing to report.", "", "😀 It is worth noting that text",
]
const paths = ["README.md", "docs/GUIDE.ru.md", "CHANGELOG.md", "ChangeLog-notes.txt", "doc.rst", "<pr-body>"]
const rows = ["# path(hex)\ttext(hex)\tpr-body\tcommit-message\tprotect(hex)\tline~rule~severity~reason(hex)~fingerprint"]
for (const path of paths) for (const text of samples) for (const mode of [0, 1, 2]) for (const protect of ["", "worth noting"]) {
  const options = { prBody: mode === 1, commitMsg: mode === 2, protectTerms: protect ? [protect] : [] }
  const findings = checkProseText(path, text, options)
  const result = findings.map((f) => [f.lineNo, f.rule, f.severity, hex(f.reason ?? ""), fingerprint(f)].join("~")).join(";") || "-"
  rows.push([hex(path), hex(text), Number(options.prBody), Number(options.commitMsg), hex(protect), result].join("\t"))
}
const content = rows.join("\n") + "\n"
if (process.argv[2] === "--write") { writeFileSync(target, content); console.log("gen-prose-fixtures: wrote fixtures") }
else if (process.argv[2] === "--check") {
  if (readFileSync(target, "utf8") !== content) { console.error("gen-prose-fixtures: out of sync"); process.exitCode = 1 }
  else console.log("gen-prose-fixtures: in sync")
} else { console.error("usage: gen-prose-fixtures.mjs --write | --check"); process.exitCode = 2 }
