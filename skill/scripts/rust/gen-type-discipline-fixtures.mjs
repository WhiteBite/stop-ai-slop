#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { checkTypeDisciplineLines } from "../src/integrity/type-discipline.mjs"
import { fingerprint } from "../src/baseline.mjs"

const target = fileURLToPath(new URL("../../../tests/oracle/v2-type-discipline.tsv", import.meta.url))
const hex = (s) => Buffer.from(s, "utf8").toString("hex") || "-"
const paths = ["a.ts", "a.tsx", "a.cts", "a.mts", "a.js", "a.py", "a.PY", "a.pyi", "a.rs"]
const texts = [
  "const a = value as unknown as T", "const a = value as any as T", "const a = value as any",
  "const a = value as any; // SAFETY: runtime checks", "const a = value as any; // SAFETY:",
  "// const a = value as any", "const s = 'value as unknown as T'", 'const s = "value as any"',
  "const a = value as any; // stop-ai-slop-ignore-line", "const a = value as any; // later",
  "const a = 'quoted'; const b = value as unknown as Map<string, unknown>",
  "const a = value as unknown as X" + "A".repeat(70),
  "x = cast(Any, value)", "def f(a: Any, b: Any):", "async def f(a: Any, b: Any, c: Any):",
  "def f(a: Any, b: int):", "def f(a: Any, b: Any): # SAFETY: external schema", "x = 'cast(Any, value)'",
  "# x = cast(Any, value)", "  * x = cast(Any, value)", "", "const emoji = '😀'; const x = y as any",
]
const cases = []
for (const path of paths) for (const text of texts) {
  cases.push([path, [text]])
  cases.push([path, ["// SAFETY: known input", text]])
  cases.push([path, ["// SAFETY:", text]])
}
const rows = ["# path(hex)\tlines(hex)\tonly-lines\tline~severity~reason(hex)~fingerprint"]
for (const [path, lines] of cases) for (const target of [null, new Set([1]), new Set([2])]) {
  const found = checkTypeDisciplineLines(path, lines, { targetLines: target })
  const result = found.map((f) => [f.lineNo, f.severity, hex(f.reason ?? ""), fingerprint(f)].join("~")).join(";") || "-"
  rows.push([hex(path), hex(lines.join("\n")), target === null ? "-" : [...target].join(","), result].join("\t"))
}
const content = rows.join("\n") + "\n"
if (process.argv[2] === "--write") { writeFileSync(target, content); console.log("gen-type-discipline-fixtures: wrote fixtures") }
else if (process.argv[2] === "--check") {
  if (readFileSync(target, "utf8") !== content) { console.error("gen-type-discipline-fixtures: out of sync"); process.exitCode = 1 }
  else console.log("gen-type-discipline-fixtures: in sync")
} else { console.error("usage: gen-type-discipline-fixtures.mjs --write | --check"); process.exitCode = 2 }
