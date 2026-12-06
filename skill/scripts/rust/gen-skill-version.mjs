#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const packagePath = fileURLToPath(new URL("../../../package.json", import.meta.url))
const target = fileURLToPath(new URL("../../version.json", import.meta.url))
const { version } = JSON.parse(readFileSync(packagePath, "utf8"))
if (typeof version !== "string" || version === "") throw new Error("package version is missing")
const content = JSON.stringify({ name: "stop-ai-slop", version }, null, 2) + "\n"
if (process.argv[2] === "--write") { writeFileSync(target, content); console.log("gen-skill-version: wrote version") }
else if (process.argv[2] === "--check") {
  if (readFileSync(target, "utf8") !== content) { console.error("gen-skill-version: out of sync"); process.exitCode = 1 }
  else console.log("gen-skill-version: in sync")
} else { console.error("usage: gen-skill-version.mjs --write | --check"); process.exitCode = 2 }
