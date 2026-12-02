#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { MUTATION_OPS } from "../src/layers/verify/mutate.mjs"
const path = fileURLToPath(new URL("../../../crates/slop-cli/src/mutation_data.json", import.meta.url))
const next = JSON.stringify(MUTATION_OPS.map(({ name, re, replace }) => ({ name, pattern: re.source, flags: re.flags, replace })), null, 2) + "\n"
if (process.argv[2] === "--write") { writeFileSync(path, next); console.log("mutation data: written") }
else if (process.argv[2] === "--check") {
  if (readFileSync(path, "utf8") !== next) { console.error("mutation data: out of sync"); process.exitCode = 1 }
  else console.log("mutation data: in sync")
} else { console.error("usage: gen-mutation-data.mjs --write | --check"); process.exitCode = 2 }
