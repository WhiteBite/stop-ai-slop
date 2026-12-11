#!/usr/bin/env node
// Inventory tests/**/*.mjs and require every runnable test to be referenced by a workflow.
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { gitListedFiles } from "./src/runtime/git.mjs"

// Helpers and manual tools under tests/ that are not CI-invoked tests.
const NON_TESTS = new Map([
  ["tests/harness-install/git-fixture.mjs", "imported helper, not a runnable test"],
  ["tests/native-mcp/node-probe.mjs", "probe process spawned by tests/native-mcp/differential.mjs"],
  ["tests/mcp/sdk-interop.mjs", "env-gated manual interop (SLOP_TEST_MCP_SDK); tracked in docs/REMAINING_WORK.md"],
  ["tests/native-mcp/sdk-smoke.mjs", "manual smoke requiring <binary> and <sdk dir> arguments"],
  ["tests/quality-corpus/mine.mjs", "manual corpus rebuild; output mined.json is not committed"],
  ["tests/quality-corpus/extract-real.mjs", "manual corpus rebuild step requiring mined.json"],
  ["tests/quality-corpus/extract-prose-negatives.mjs", "manual network refresh of pinned human-prose excerpts"],
  ["tests/quality-corpus/synthetic.mjs", "data module imported by build-corpus.mjs"],
])

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

export function unreferencedTests(tests, workflows) {
  const missing = []
  for (const path of tests) {
    if (NON_TESTS.has(path)) continue
    const re = new RegExp(`(?<![\\w/.-])(?:\\./)?${escapeRe(path)}(?![\\w/.-])`)
    if (!workflows.some((text) => re.test(text))) missing.push(path)
  }
  return missing.sort()
}

export function discoverTests(root) {
  const files = gitListedFiles(root)
  if (files === null) throw new Error("test inventory requires a Git repository")
  const tests = []
  for (const path of files) {
    if (!/^tests\/.+\.mjs$/.test(path)) continue
    if (!/^[A-Za-z0-9._/-]+$/.test(path)) throw new Error(`unsafe test path: ${JSON.stringify(path)}`)
    tests.push(path)
  }
  return [...new Set(tests)].sort()
}

export function discoverWorkflows(root) {
  const files = gitListedFiles(root)
  if (files === null) throw new Error("workflow inventory requires a Git repository")
  return files
    .filter((path) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(path))
    .map((path) => readFileSync(resolve(root, path), "utf8"))
}

const invoked = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invoked) {
  const root = fileURLToPath(new URL("../../", import.meta.url))
  const tests = discoverTests(root)
  const workflows = discoverWorkflows(root)
  if (workflows.length === 0) throw new Error("no workflow files found")
  const missing = unreferencedTests(tests, workflows)
  for (const path of missing) console.error(`test file is not referenced by any workflow: ${path}`)
  for (const [path, reason] of NON_TESTS) {
    if (tests.includes(path)) console.log(`allowlisted non-test: ${path} (${reason})`)
  }
  if (missing.length) process.exitCode = 1
  else console.log(`test CI inventory: ${tests.length} files under tests/, all referenced by a workflow or allowlisted`)
}
