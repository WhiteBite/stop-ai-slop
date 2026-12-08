#!/usr/bin/env node
import { fileURLToPath } from "node:url"
import { MUTATION_OPS } from "../src/layers/verify/mutate.mjs"
import { runGenerator } from "../lib/run-generator.mjs"
const path = fileURLToPath(new URL("../../../crates/slop-cli/src/mutation_data.json", import.meta.url))
const next = JSON.stringify(MUTATION_OPS.map(({ name, re, replace }) => ({ name, pattern: re.source, flags: re.flags, replace })), null, 2) + "\n"
runGenerator({ name: "gen-mutation-data", target: path, content: next, wrote: "mutation data: written", inSync: "mutation data: in sync", outOfSync: "mutation data: out of sync" })
