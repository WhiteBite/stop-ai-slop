#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { collectSuppressions } from "../src/detect.mjs"
import { makeClassify, profileFor } from "../src/profiles.mjs"

const target = fileURLToPath(new URL("../../../tests/oracle/v2-suppression.tsv", import.meta.url))
const hex = (s) => Buffer.from(s, "utf8").toString("hex") || "-"
const list = (s) => s === null ? "*" : [...s].sort().join(",") || "_"
function generate() {
  const rows = ["# path(hex)\tlines(hex)\tdiff\tfile-all\tfile-scoped\tper-line\tself-suppress"]
  const examples = [
    ["a.ts", "// stop-ai-slop-ignore-next-line vend/step-numbered\n// Step 1\ncode"],
    ["a.ts", "// stop-ai-slop-ignore-file\ncode"],
    ["a.ts", "// stop-ai-slop-ignore-file unknown\ncode"],
    ["a.ts", "// stop-ai-slop-ignore-file vend/step-numbered changelog-marker -- required\n// stop-ai-slop-ignore-file vend/generic-todo\ncode"],
    ["a.ts", "// stop-ai-slop-ignore-next-line bogus\n// Step 1\ncode"],
    ["a.ts", "// stop-ai-slop-ignore-next-line -- why\n// Step 1\ncode"],
    ["a.ts", "// stop-ai-slop-ignore-next-line vend/step-numbered\n// stop-ai-slop-ignore-line changelog-marker\ncode"],
    ["a.ts", "const a = 'stop-ai-slop-ignore-line' // stop-ai-slop-ignore-line changelog-marker\ncode"],
    ["a.ts", "const a = 'stop-ai-slop-ignore-line changelog-marker'\n// stop-ai-slop-ignore-next-line vend/step-numberedmore\ncode"],
    ["a.ts", "/**\n * stop-ai-slop-ignore-file\n */\n// stop-ai-slop-ignore-line vend/step-numbered\ncode"],
    ["a.py", '"""\nstop-ai-slop-ignore-file\n"""\n# stop-ai-slop-ignore-line vend/generic-todo\ncode'],
    ["a.py", "code = 'x' # stop-ai-slop-ignore-next-line long-comment\n# long\ncode"],
    ["a.html", "<!-- stop-ai-slop-ignore-line long-comment -->\ncode"],
    ["a.sql", "-- stop-ai-slop-ignore-next-line vend/step-numbered\n-- Step 1\ncode"],
    ["a.bat", ":: stop-ai-slop-ignore-next-line vend/step-numbered\n:: Step 1"],
    ["a.ts", "// prose stop-ai-slop-ignore-next-line\n// stop-ai-slop-ignore-next-line\n// x"],
    ["a.ts", "// stop-ai-slop-ignore-line, vend/step-numbered\n// x"],
    ["a.ts", "// stop-ai-slop-ignore-file_foo\n// stop-ai-slop-ignore-line vend/generic-todo\ncode"],
    ["a.yaml", "key: |\n  stop-ai-slop-ignore-file\nout: 1"],
    ["a.yaml", "# stop-ai-slop-ignore-next-line vend/generic-todo\nkey: value # todo: fix"],
  ]
  for (const [path, text] of examples) for (const diff of [false, true]) {
    const lines = text.split("\n"), profile = profileFor(path), classifier = makeClassify(profile)
    const classes = lines.map((line) => classifier(line))
    const result = collectSuppressions(lines, classes, profile, diff)
    const per = [...result.perLine].sort(([a], [b]) => a - b).map(([n, s]) => `${n}:${list(s)}`).join(";") || "-"
    rows.push([hex(path), hex(text), Number(diff), Number(result.fileAll), list(result.fileScoped), per, result.selfSuppress.join(",") || "-"].join("\t"))
  }
  return rows.join("\n") + "\n"
}
const content = generate()
if (process.argv[2] === "--write") { writeFileSync(target, content); console.log("gen-suppression-fixtures: wrote fixtures") }
else if (process.argv[2] === "--check") {
  if (readFileSync(target, "utf8") !== content) { console.error("gen-suppression-fixtures: out of sync"); process.exitCode = 1 }
  else console.log("gen-suppression-fixtures: in sync")
} else { console.error("usage: gen-suppression-fixtures.mjs --write | --check"); process.exitCode = 2 }
