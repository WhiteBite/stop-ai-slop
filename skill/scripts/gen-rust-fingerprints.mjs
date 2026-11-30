#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { COMMENT_CASES } from "./gen-oracle.mjs"
import { detectCommentSlop, isGeneratedFile, profileFor } from "./scan.mjs"
import { SECURITY_RULES } from "./src/rules.mjs"
import { fingerprint } from "./src/baseline.mjs"

const target = fileURLToPath(new URL("../../tests/oracle/v2-fingerprints.tsv", import.meta.url))
const oracle = JSON.parse(readFileSync(new URL("../../tests/oracle/v2-oracle.json", import.meta.url), "utf8"))
const hex = (text) => Buffer.from(text, "utf8").toString("hex")
const rows = ["# case\trule\tfingerprint\thex-encoded source lines (comma-separated)"]
for (const sample of COMMENT_CASES) {
  let findings = detectCommentSlop(sample.lines, profileFor(sample.file), false, null, null)
  if (isGeneratedFile(sample.file, sample.lines.join("\n"), null)) {
    findings = findings.filter((f) => SECURITY_RULES.has(f.rule))
  }
  findings.sort((a, b) => a.lineNo - b.lineNo || (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0))
  const expected = oracle.comments.find((c) => c.name === sample.name)?.expected
  if (!expected || JSON.stringify(findings.map((f) => fingerprint(f))) !== JSON.stringify(expected.map((f) => f.fp))) {
    throw new Error(`oracle fingerprint mismatch for ${sample.name}; regenerate the oracle first`)
  }
  for (const f of findings) rows.push([sample.name, f.rule, fingerprint(f), f.lines.map(hex).join(",")].join("\t"))
}
const content = rows.join("\n") + "\n"
if (process.argv[2] === "--write") {
  writeFileSync(target, content)
  console.log("gen-rust-fingerprints: wrote fixtures")
} else if (process.argv[2] === "--check") {
  if (readFileSync(target, "utf8") !== content) {
    console.error("gen-rust-fingerprints: out of sync; run node skill/scripts/gen-rust-fingerprints.mjs --write")
    process.exitCode = 1
  } else console.log("gen-rust-fingerprints: in sync")
} else {
  console.error("usage: gen-rust-fingerprints.mjs --write | --check")
  process.exitCode = 2
}
