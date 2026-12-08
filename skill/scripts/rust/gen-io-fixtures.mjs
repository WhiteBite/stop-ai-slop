#!/usr/bin/env node
import { fileURLToPath } from "node:url"
import { decodeText } from "../src/runtime/diskio.mjs"
import { multisetDiffLines } from "../src/detect.mjs"
import { runGenerator } from "../lib/run-generator.mjs"

const target = fileURLToPath(new URL("../../../tests/oracle/v2-io.tsv", import.meta.url))
const hex = (s) => Buffer.from(s, "utf8").toString("hex")
const byteCases = ["", "616263", "61ff62", "efbbbf6162", "fffE41003dd800de", "feff0041d83dde00", "fffefffe410042", "fffe00d8", "feffdc00", "fffe00d84100", "f09f988000", "610062"]
const changes = [
  ["a\nb\na\n", "a\nb\na\na\nnew\n"], ["", ""], ["a", "a\n"], ["a\r\nb", "b\na"],
  ["a\nb\n", "b\na\n"], ["x\nx\ny", "x\ny\nx\nx"], ["a\rb", "a\nb"], ["ёж\n😀", "😀\nёж\n😀"],
]
function generate() {
  const rows = ["# kind\tinput\toutput\textra"]
  for (const input of byteCases) {
    const text = decodeText(Buffer.from(input, "hex"))
    rows.push(["decode", input.toLowerCase(), hex(text), text.slice(0, 8192).includes("\0") ? "0" : "1"].join("\t"))
  }
  for (const [old, next] of changes) {
    const delta = multisetDiffLines(old, next)
    rows.push(["diff", hex(old), hex(next), delta.added.map(hex).join(",") + ":" + delta.lineNos.join(",")].join("\t"))
  }
  return rows.join("\n") + "\n"
}
const content = generate()
runGenerator({ name: "gen-io-fixtures", target, content })
