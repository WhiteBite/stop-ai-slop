#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { detectCommentSlop } from "../src/detect.mjs"
import { profileFor } from "../src/profiles.mjs"
import { SECURITY_RULES } from "../src/rules.mjs"

const target = fileURLToPath(new URL("../../../tests/oracle/v2-security-scan.tsv", import.meta.url))
const hex = (s) => Buffer.from(s, "utf8").toString("hex") || "-"
const cp = (...values) => String.fromCodePoint(...values)
function generate() {
  const rows = ["# path(hex)\tlines(hex)\tdiff\texpected line:rule:severity"]
  const strings = ["", "clean", cp(0xfeff) + "a", "a" + cp(0xfeff), cp(0x200b), cp(0x200e), cp(0x202e), "x" + cp(0x7ed3), cp(0x7ed3) + "x", "😀" + cp(0x200d) + "💻", "x" + cp(0x200d), "\\u" + "202e", "\\u" + "200e", "abc" + cp(0x200e, 0x202e), cp(0x2060)]
  const prefixes = ["const a = ", "// ", "/* ", "# ", "x = 1 // "]
  const profiles = ["a.ts", "a.rs", "a.go", "a.py", "a.md", "a.yaml"]
  const cases = []
  for (const file of profiles) for (const prefix of prefixes) for (const text of strings) cases.push([file, [prefix + text]])
  cases.push(
    ["a.yaml", ["data: |", "  x" + cp(0x7ed3), "  x" + cp(0x202e), "code: ok"]],
    ["a.yaml", ["data: >- # why", "\t  x" + cp(0x7ed3), "x: " + cp(0x7ed3) + "x"]],
    ["a.yaml", ["data: |", "  # stop-ai-slop-ignore-file", "x" + cp(0x7ed3)]],
    ["a.ts", ["// stop-ai-slop-ignore-next-line vend/bidi-controls", "const a = 'x" + cp(0x202e) + "'", "const b = 'x" + cp(0x202e) + "'"]],
    ["a.ts", ["// stop-ai-slop-ignore-file vend/zero-width-chars", "const a = 'x" + cp(0x200b) + "'", "x" + cp(0x7ed3)]],
    ["a.ts", ["// stop-ai-slop-ignore-file", "x" + cp(0x200b, 0x202e)]],
    ["a.ts", ['/**', 'x' + cp(0x7ed3), '*/', 'x' + cp(0x7ed3)]],
    ["a.py", ['"""', 'x' + cp(0x7ed3), '"""', 'x' + cp(0x7ed3)]],
    ["a.ts", ["/*", "x" + cp(0x7ed3), "*/", "x" + cp(0x7ed3)]],
  )
  for (const [file, lines] of cases) for (const diff of [false, true]) {
    const findings = detectCommentSlop(lines, profileFor(file), diff, null, null).filter((f) => SECURITY_RULES.has(f.rule))
    const expected = findings.map((f) => `${f.lineNo}:${f.rule}:${f.severity}`).join(",") || "-"
    rows.push([hex(file), hex(lines.join("\n")), Number(diff), expected].join("\t"))
  }
  return rows.join("\n") + "\n"
}
const content = generate()
if (process.argv[2] === "--write") { writeFileSync(target, content); console.log("gen-security-fixtures: wrote fixtures") }
else if (process.argv[2] === "--check") {
  if (readFileSync(target, "utf8") !== content) { console.error("gen-security-fixtures: out of sync"); process.exitCode = 1 }
  else console.log("gen-security-fixtures: in sync")
} else { console.error("usage: gen-security-fixtures.mjs --write | --check"); process.exitCode = 2 }
