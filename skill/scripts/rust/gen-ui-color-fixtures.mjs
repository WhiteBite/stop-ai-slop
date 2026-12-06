#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { contrastRatio, NAMED_COLORS, parseColor, relativeLuminance } from "../src/layers/ui/wcag.mjs"

const target = fileURLToPath(new URL("../../../tests/oracle/v2-ui-colors.tsv", import.meta.url))
const hex = (s) => Buffer.from(s, "utf8").toString("hex") || "-"
const raws = ["", "invalid", "#fff", "#1234", "#Aa22ff", "#01020380", "#12", "transparent", "  RED !important ",
  "rgb(0, 0, 0)", "rgb(300, 2, 5)", "rgb(2  3  4 / 50%)", "rgba(33, 44, 55, 0.5)", "rgb(1.2.3, 0, 0)",
  "hsl(0, 0%, 0%)", "hsl(360deg, 100%, 50%)", "hsla(240,100%,50%,25%)", "hsl(3 50% 50% / .5)",
  "var(--primary)", "var(--alias)", "var(--missing, #fff)", "var(--missing)", "var(--transparent)"]
raws.push(...Object.keys(NAMED_COLORS))
for (const n of [0, 1, 10, 50, 100, 128, 191, 255, 300]) {
  raws.push(`#${n.toString(16).padStart(2, "0").slice(-2)}55aa`, `rgb(${n}, 32, 128)`, `rgba(${n}, 255, 0, 0.5)`, `hsl(${n}, 90%, 35%)`)
}
const vars = new Map([["--primary", "#336699"], ["--alias", "var(--primary)"], ["--transparent", "rgba(0,0,0,0)"]])
const encodeColor = (c) => c === null ? "-" : [c.r, c.g, c.b, c.a].map(String).join(",")
const num = (n) => n === null ? "-" : String(n)
const rows = ["# fg(hex)\tbg(hex)\tfg-rgba\tbg-rgba\tfg-luminance\tcontrast"]
for (const fg of raws) for (const bg of ["#fff", "black", "transparent", "rgba(20, 30, 40, 0.7)", "var(--primary)", "not-a-color"]) {
  const f = parseColor(fg, vars), b = parseColor(bg, vars)
  rows.push([hex(fg), hex(bg), encodeColor(f), encodeColor(b), f === null ? "-" : num(relativeLuminance(f)), num(contrastRatio(f, b))].join("\t"))
}
const content = rows.join("\n") + "\n"
if (process.argv[2] === "--write") { writeFileSync(target, content); console.log("gen-ui-color-fixtures: wrote fixtures") }
else if (process.argv[2] === "--check") {
  if (readFileSync(target, "utf8") !== content) { console.error("gen-ui-color-fixtures: out of sync"); process.exitCode = 1 }
  else console.log("gen-ui-color-fixtures: in sync")
} else { console.error("usage: gen-ui-color-fixtures.mjs --write | --check"); process.exitCode = 2 }
