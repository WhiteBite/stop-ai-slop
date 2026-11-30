#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { WHY_MARKERS } from "../src/markers.mjs"

const target = fileURLToPath(new URL("../../../tests/oracle/v2-why.tsv", import.meta.url))
const hex = (s) => Buffer.from(s, "utf8").toString("hex") || "-"
function generate() {
  const rows = ["# input(hex)\tWHY_MARKERS.test"]
  const terms = ["because", "since", "otherwise", "workaround", "workarounds", "caveat", "caveats", "to avoid", "by design", "however", "trade-off", "tradeoffs", "fail when", "fails when", "e.g.", "invariants", "note:", "so that", "in order to", "must", "cannot", "never", "потому что", "иначе", "воркэраунд", "обход", "чтобы", "специально", "напр.", "denn", "sonst", "um zu vermeiden", "car", "sinon", "contournement", "pour éviter", "porque", "si no", "solución alternativa", "para evitar"]
  for (const term of terms) for (const [left, right] of [["", ""], ["x", "x"], [" ", " "], ["_", "_"], ["4", "4"], ["é", "é"], ["я", "я"], [".", "."]]) for (const value of [term, term.toUpperCase(), term.replaceAll(" ", "\t ")]) {
    const text = left + value + right
    rows.push([hex(text), Number(WHY_MARKERS.test(text))].join("\t"))
  }
  return rows.join("\n") + "\n"
}
const content = generate()
if (process.argv[2] === "--write") { writeFileSync(target, content); console.log("gen-why-fixtures: wrote fixtures") }
else if (process.argv[2] === "--check") {
  if (readFileSync(target, "utf8") !== content) { console.error("gen-why-fixtures: out of sync"); process.exitCode = 1 }
  else console.log("gen-why-fixtures: in sync")
} else { console.error("usage: gen-why-fixtures.mjs --write | --check"); process.exitCode = 2 }
