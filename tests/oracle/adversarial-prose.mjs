#!/usr/bin/env node
// expectations are human-audited and pin behavior regardless of which engine is right
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { checkProseText } from "../../skill/scripts/src/layers/prose/checks.mjs"

const decode = (s) => (s === "-" ? "" : Buffer.from(s, "hex").toString("utf8"))
const file = fileURLToPath(new URL("v2-prose-adversarial.tsv", import.meta.url))
const rows = readFileSync(file, "utf8").split("\n").filter((l) => l !== "" && !l.startsWith("#"))
let failed = 0
for (const row of rows) {
  const [pathHex, textHex, pr, cm, expect] = row.split("\t")
  const path = decode(pathHex)
  const text = decode(textHex)
  const findings = checkProseText(path, text, { prBody: pr === "1", commitMsg: cm === "1", protectTerms: [] })
  const actual = findings.map((f) => `${f.lineNo}:${f.rule}`).join(";") || "-"
  const note = row.split("\t")[5] ?? ""
  if (actual !== expect) {
    failed++
    console.error(`MISMATCH [${note}]\n  input: ${JSON.stringify(text).slice(0, 90)}\n  expect: ${expect}\n  actual: ${actual}`)
  }
}
if (rows.length < 25) {
  console.error(`adversarial oracle too small: ${rows.length} cases`)
  process.exit(1)
}
if (failed > 0) {
  console.error(`adversarial-prose: ${failed}/${rows.length} case(s) diverge from pinned expectations`)
  process.exit(1)
}
console.log(`adversarial-prose: ${rows.length} hand-written cases pinned`)
