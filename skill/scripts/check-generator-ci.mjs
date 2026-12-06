#!/usr/bin/env node
// Inventory the repository's conventional generators and their literal CI check steps.
import { lstatSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { gitListedFiles } from "./src/runtime/git.mjs"

export function missingGeneratorChecks(generators, workflow) {
  const steps = new Set(workflow.split(/\r?\n/).map((line) => line.trim()))
  return [...generators].filter((path) => !steps.has(`- run: node ${path} --check`)).sort()
}

export function discoverGenerators(root) {
  const files = gitListedFiles(root)
  if (files === null) throw new Error("generator inventory requires a Git repository")
  const generators = []
  for (const path of files) {
    if (!/(?:^|\/)gen-[^/]+\.mjs$/.test(path)) continue
    if (!/^[A-Za-z0-9._/-]+$/.test(path)) throw new Error(`unsafe generator path: ${JSON.stringify(path)}`)
    const stat = lstatSync(resolve(root, path))
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`generator must be a regular file: ${path}`)
    generators.push(path)
  }
  return [...new Set(generators)].sort()
}

const invoked = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invoked) {
  const root = fileURLToPath(new URL("../../", import.meta.url))
  const generators = discoverGenerators(root)
  const workflow = readFileSync(resolve(root, ".github/workflows/slop.yml"), "utf8")
  const missing = missingGeneratorChecks(generators, workflow)
  for (const path of missing) console.error(`generator has no literal --check CI step: ${path}`)
  if (missing.length) process.exitCode = 1
  else console.log(`generator CI inventory: ${generators.length} literal --check steps present (workflow execution not verified)`)
}
