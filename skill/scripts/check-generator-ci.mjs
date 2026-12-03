#!/usr/bin/env node
// Inventory the repository's conventional generators and their literal CI check steps.
import { readFileSync, readdirSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

export function missingGeneratorChecks(generators, workflow) {
  const steps = new Set(workflow.split(/\r?\n/).map((line) => line.trim()))
  return [...generators].filter((path) => !steps.has(`- run: node ${path} --check`)).sort()
}

const invoked = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invoked) {
  const root = fileURLToPath(new URL("../../", import.meta.url))
  const directories = ["skill/scripts", "skill/scripts/rust"]
  const generators = directories.flatMap((dir) => readdirSync(resolve(root, dir), { withFileTypes: true })
    .filter((entry) => entry.isFile() && /^gen-.*\.mjs$/.test(entry.name))
    .map((entry) => `${dir}/${entry.name}`))
  const workflow = readFileSync(resolve(root, ".github/workflows/slop.yml"), "utf8")
  const missing = missingGeneratorChecks(generators, workflow)
  for (const path of missing) console.error(`generator has no literal --check CI step: ${path}`)
  if (missing.length) process.exitCode = 1
  else console.log(`generator CI inventory: ${generators.length} literal --check steps present (workflow execution not verified)`)
}
