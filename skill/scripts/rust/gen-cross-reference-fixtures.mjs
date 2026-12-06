#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { isCrossFileRef } from "../src/markers.mjs"

const target = fileURLToPath(new URL("../../../tests/oracle/v2-cross-reference.tsv", import.meta.url))
const hex = (s) => Buffer.from(s, "utf8").toString("hex") || "-"
const rows = ["# input(hex)\tisCrossFileRef"]
const prefixes = ["", "see ", "https://", "@", ".", "/", "_", "é", "one.invalid:5 and "]
const paths = ["", "dir/", "./", "../", "dir\\\\", "a.b/", "a//", "a/../", "-x/"]
const names = ["foo", "foo-bar", "a.b", "_", "-", "é", "foo+"]
const extensions = ["ts", "TS", "abc", "abcdef", "py", "1", "rsx", "svelte", "h"]
const suffixes = [":4", ":1 text", ":x", ":", ":33:5", "#4"]
for (const pre of prefixes) for (const path of paths) for (const name of names) for (const ext of extensions) for (const suffix of suffixes) {
  const text = `${pre}${path}${name}.${ext}${suffix}`
  rows.push([hex(text), Number(isCrossFileRef(text))].join("\t"))
}
const content = rows.join("\n") + "\n"
if (process.argv[2] === "--write") { writeFileSync(target, content); console.log("gen-cross-reference-fixtures: wrote fixtures") }
else if (process.argv[2] === "--check") {
  if (readFileSync(target, "utf8") !== content) { console.error("gen-cross-reference-fixtures: out of sync"); process.exitCode = 1 }
  else console.log("gen-cross-reference-fixtures: in sync")
} else { console.error("usage: gen-cross-reference-fixtures.mjs --write | --check"); process.exitCode = 2 }
