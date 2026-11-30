#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { BIDI, BIDI_MARK, CJK_ADJACENT, zeroWidthHit, stripBadInvisibles } from "../src/markers.mjs"

const target = fileURLToPath(new URL("../../../tests/oracle/v2-unicode.tsv", import.meta.url))
const hex = (text) => Buffer.from(text, "utf8").toString("hex")
const cp = (...values) => String.fromCodePoint(...values)
function generate() {
  const rows = ["# text(hex)\tline index\tcomment offset\tzero width\tbidi\tmark\tcjk\tstripped(hex)"]
  const codepoints = [0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x2060, 0xfeff, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069, 0x2e80, 0x3400, 0x4e00, 0xf900, 0x3040, 0xac00]
  const lines = ["plain", "", cp(0x1f469, 0x200d, 0x1f4bb), cp(0xfeff) + "a" + cp(0xfeff), "😀" + cp(0x200e) + "A", ...codepoints.flatMap((c) => [cp(c) + "a", "a" + cp(c), "😀" + cp(c) + " // hi"]), ...["202a", "202E", "2066", "2069", "200e", "200F", "202f"].map((s) => "\\u" + s)]
  for (const line of lines) for (const index of [0, 1]) for (const comment of [0, 2, 3, Infinity]) {
    rows.push([hex(line), index, Number.isFinite(comment) ? comment : "-", Number(zeroWidthHit(line, index)), Number(BIDI.test(line)), Number(BIDI_MARK.test(line)), Number(CJK_ADJACENT.test(line)), (hex(stripBadInvisibles(line, index, comment)) || "-")].join("\t"))
  }
  return rows.join("\n") + "\n"
}
const content = generate()
if (process.argv[2] === "--write") { writeFileSync(target, content); console.log("gen-unicode-fixtures: wrote fixtures") }
else if (process.argv[2] === "--check") {
  if (readFileSync(target, "utf8") !== content) { console.error("gen-unicode-fixtures: out of sync"); process.exitCode = 1 }
  else console.log("gen-unicode-fixtures: in sync")
} else { console.error("usage: gen-unicode-fixtures.mjs --write | --check"); process.exitCode = 2 }
