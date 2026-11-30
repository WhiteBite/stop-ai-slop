#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { detectCommentSlop } from "../src/detect.mjs"
import { profileFor } from "../src/profiles.mjs"
import { COMMENT_CASES } from "../gen-oracle.mjs"
import { fingerprint } from "../src/baseline.mjs"

const target = fileURLToPath(new URL("../../../tests/oracle/v2-marker-scan.tsv", import.meta.url))
const combinedTarget = fileURLToPath(new URL("../../../tests/oracle/v2-selected-scan.tsv", import.meta.url))
const hex = (s) => Buffer.from(s, "utf8").toString("hex") || "-"
const supported = new Set(["long-comment", "multi-line-comment", "vend/file-summary-header", "vend/step-numbered", "vend/section-divider", "vend/markdown-in-comment", "vend/generic-todo", "vend/self-suppression", "vend/this-function-opener", "vend/ai-vocab-density", "vend/cross-file-ref"])
const securityRules = ["vend/zero-width-chars", "vend/bidi-controls", "vend/cjk-noise"]
function generate(combined = false) {
  const rows = ["# path(hex)\tlines(hex)\tdiff\tmax-length\tfile-suppressed\tline~rule~severity~reason(hex)~fingerprint"]
  const cases = COMMENT_CASES.map((c) => [c.file, c.lines])
  const texts = ["Step 1: check", "step 30abc", "Step1: nope", "Шаг 3: test", "Schritt 9", "Étape 3", "Paso 4", "1. check", "11.9 version", "123.a", "= = = = = =", "------", "──────", "**note**", "- bullet", "-no bullet", "|a|b|", "|a||b|", "|a||", "TODO later", "todoé", "FIXME(#42) later", "FIXME(ABC-42) later", "XXX issue", "abcXXXdef", "4XXX4", "TODO: https://example.com", "TODO: https://", "NOTE ABC-1 TODO", "This function computes", "This functional value", "Эта функция считает", "Данный метод считает", "Diese Funktion rechnet", "Cette fonction calcule", "Esta función calcula", "meticulous intricate pivotal", "file.ts:42", "path/to/file.abc:17", "host.local:123", "host.local:123 file.ts:7", "https://host/a.ts:42", "foo\\bar.py:5", "x/file.abcdef:2", "./x.rs:8", "bad@file.ts:3", "a.b/file.cs:123", "normal"]
  const profiles = [["a.ts", "//"], ["a.rs", "//"], ["a.go", "//"], ["a.py", "#"], ["a.yaml", "#"], ["a.sql", "--"], ["a.lua", "--"], ["a.md", "<!--"], ["a.feature", "#"]]
  for (const [file, prefix] of profiles) for (const text of texts) {
    cases.push([file, [`${prefix} ${text}`, "code"]])
    cases.push([file, [`code = 1 ${prefix} ${text}`]])
  }
  cases.push(
    ["a.ts", ["// stop-ai-slop-ignore-file", "// Step 1", "// TODO"]],
    ["a.ts", ["// stop-ai-slop-ignore-next-line vend/step-numbered", "// Step 1", "// TODO"]],
    ["a.ts", ["// stop-ai-slop-ignore-next-line", "// Step 1"]],
    ["a.ts", ["// stop-ai-slop-ignore-file unknown", "// Step 1"]],
    ["a.ts", ["// ==UserScript==", "// Step 1", "// ==/UserScript==", "// TODO"]],
    ["a.rs", ["/// Step 1", "/// TODO", "pub fn x() {}"]],
    ["a.ts", ["/**", " * TODO", " * Step 1", " */", "code"]],
    ["a.py", ['"""TODO', "Step 1", '"""', "x=1"]],
    ["a.yaml", ["value: |", "  # Step 1", "  # TODO", "other: 1"]],
    ["a.ts", ["/*", "  TODO", "  Step 1", "*/", "code"]],
    ["a.ts", ["// " + "a".repeat(118), "code"]],
    ["a.ts", ["// " + "a".repeat(117), "code"]],
    ["a.ts", ["// " + "😀".repeat(60), "code"]],
    ["a.ts", ["// " + "a".repeat(150) + " because valid", "code"]],
    ["a.ts", ["// " + "a".repeat(150) + " https://" + "x".repeat(30), "code"]],
    ["a.ts", ["// " + "a".repeat(150) + " https://" + "x".repeat(29), "code"]],
    ["a.ts", ["/** " + "a".repeat(150) + " */", "code"]],
    ["a.ts", ["let x = 0 // " + "a".repeat(150)]],
    ["a.ts", ["// " + String.fromCodePoint(0x200b) + "Step 1", "const a = 1 // TODO"]],
    ["a.ts", ["// first", "// second", "const x" + String.fromCodePoint(0x202e) + " = 1", "// TODO"]],
    ["a.ts", ["// stop-ai-slop-ignore-next-line vend/zero-width-chars", "// " + String.fromCodePoint(0x200b) + "Step 1"]],
    ["a.ts", ["// ==UserScript==", "// " + String.fromCodePoint(0x200b) + "TODO", "// ==/UserScript=="]],
    ["a.ts", ["const x" + String.fromCodePoint(0x200e, 0x202e) + String.fromCodePoint(0x4e2d) + "x = 1"]],
    ["a.ts", ["// meticulous and vibrant", "// pivotal", "code"]],
    ["a.ts", ["// meticulous meticulous", "// pivotal", "code"]],
    ["a.ts", ["let x = 0 // meticulous vibrant pivotal"]],
    ["a.ts", ["/** meticulous vibrant pivotal */", "code"]],
    ["a.ts", ["// stop-ai-slop-ignore-line vend/ai-vocab-density meticulous vibrant pivotal", "code"]],
    ["a.py", ['"""This function works."""', "code"]],
    ["a.ts", ["// first", "// second", "code"]],
    ["a.ts", ["// first because stable", "// second", "code"]],
    ["a.ts", ["// first because " + "x".repeat(240), "// second", "code"]],
    ["a.ts", ["// first because stable", "// second", "// third", "code"]],
    ["a.ts", ["// copyright 2026", "// free to use", "code"]],
    ["a.ts", ["// first", "// SPDX-License-Identifier: MIT", "code"]],
    ["a.ts", ["// first", "// second", "// license", "// fourth", "code"]],
    ["a.ts", ["// ==UserScript==", "// name", "// ==/UserScript==", "code"]],
    ["a.ts", ["const a = 1", "// ==UserScript==", "// name", "// ==/UserScript==", "code"]],
    ["a.ts", ["// stop-ai-slop-ignore-next-line multi-line-comment", "// first", "// second", "code"]],
    ["a.ts", ["#!/bin/node", "// first", "// second", "code"]],
    ["a.go", ["// Serve serves HTTP", "// Handles connections", "func Serve() {}"]],
    ["a.go", ["// Serve serves HTTP", "// Handles connections", "func (s *Server) Serve() {}"]],
    ["a.go", ["// Handler is a type", "// Handles connections", "type Handler struct {}"]],
    ["a.go", ["// Other serves HTTP", "// Handles connections", "func Serve() {}"]],
    ["a.feature", ["# first", "# second", "Given code"]],
    ["a.ts", ["/*", "* first", "* second", "*/", "code"]],
    ["a.yaml", ["x: |", "  # first", "  # second", "y: 1"]],

  )
  const optionsCases = [
    ["a.ts", ["// Step 1: " + "x".repeat(30), "// TODO and vibrant meticulous pivotal", "code"], 15, ["vend/step-numbered", "vend/ai-vocab-density"]],
    ["a.ts", ["// because " + "x".repeat(30), "// two", "code"], 12, ["multi-line-comment"]],
    ["a.ts", ["// " + String.fromCodePoint(0x200b) + "Step 1", "code"], 3, ["vend/zero-width-chars", "long-comment"]],
  ]
  for (const [file, lines, maxLength, suppressed] of [...cases, ...optionsCases]) for (const diff of [false, true]) {
    const findings = detectCommentSlop(lines, profileFor(file), diff, suppressed ? new Set(suppressed) : null, maxLength === undefined ? null : { maxLength }).filter((f) => supported.has(f.rule) || (combined && securityRules.includes(f.rule)))
    const expected = findings.map((f) => [f.lineNo, f.rule, f.severity, hex(f.reason ?? ""), fingerprint(f)].join("~")).join(";") || "-"
    rows.push([hex(file), hex(lines.join("\n")), Number(diff), maxLength ?? "-", suppressed?.join(",") ?? "-", expected].join("\t"))
  }
  return rows.join("\n") + "\n"
}
const outputs = [[target, generate()], [combinedTarget, generate(true)]]
if (process.argv[2] === "--write") {
  for (const [path, content] of outputs) writeFileSync(path, content)
  console.log("gen-marker-scan-fixtures: wrote fixtures")
} else if (process.argv[2] === "--check") {
  if (outputs.some(([path, content]) => readFileSync(path, "utf8") !== content)) { console.error("gen-marker-scan-fixtures: out of sync"); process.exitCode = 1 }
  else console.log("gen-marker-scan-fixtures: in sync")
} else { console.error("usage: gen-marker-scan-fixtures.mjs --write | --check"); process.exitCode = 2 }
