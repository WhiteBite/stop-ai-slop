#!/usr/bin/env node
import assert from "node:assert/strict"
import { lstatSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { discoverGenerators, missingGeneratorChecks } from "../../skill/scripts/check-generator-ci.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url))
export function validateManifest(manifest, discovered, exists) {
  const problems = []
  const safe = (p) => typeof p === "string" && /^[A-Za-z0-9._/-]+$/.test(p) && p.split("/").every((part) => part !== "" && part !== "." && part !== "..")
  if (manifest?.version !== 1 || !Array.isArray(manifest.generators)) return ["invalid manifest version or entries"]
  const scripts = [], outputs = new Set()
  for (const entry of manifest.generators) {
    if (!entry || !safe(entry.script) || !Array.isArray(entry.directInputs) || !Array.isArray(entry.outputs) || entry.outputs.length === 0) { problems.push("invalid generator entry"); continue }
    scripts.push(entry.script)
    for (const [kind, paths] of [["input", entry.directInputs], ["output", entry.outputs]]) {
      if (new Set(paths).size !== paths.length) problems.push(`${entry.script}: duplicate ${kind}`)
      for (const path of paths) {
        if (!safe(path) || !exists(path)) problems.push(`${entry.script}: invalid or missing ${kind}: ${JSON.stringify(path)}`)
        if (kind === "output") {
          if (outputs.has(path)) problems.push(`duplicate generator output: ${path}`)
          outputs.add(path)
        }
      }
    }
    if (!exists(entry.script)) problems.push(`missing generator ${entry.script}`)
  }
  if (new Set(scripts).size !== scripts.length) problems.push("duplicate generator")
  const expected = [...discovered].sort(), actual = [...scripts].sort()
  if (JSON.stringify(expected) !== JSON.stringify(actual)) problems.push("generator inventory differs from discovered scripts")
  return problems
}
export function readManifest() { return JSON.parse(readFileSync(resolve(root, "docs/generator-manifest.json"), "utf8")) }
const invoked = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invoked) {
  const discovered = discoverGenerators(root), manifest = readManifest()
  const exists = (path) => { try { const s = lstatSync(resolve(root, path)); return s.isFile() && !s.isSymbolicLink() } catch { return false } }
  assert.deepEqual(validateManifest(manifest, discovered, exists), [])
  // Catch changes to ordinary static relative imports, not computed imports or transitive reads.
  for (const entry of manifest.generators) {
    const source = readFileSync(resolve(root, entry.script), "utf8")
    for (const match of source.matchAll(/^\s*(?:import|export)\s+[^\n]*?\s+from\s+["'](\.{1,2}\/[^"']+)["']/gm)) {
      const path = resolve(root, dirname(entry.script), match[1]).slice(root.length).replaceAll("\\", "/")
      assert(entry.directInputs.includes(path), `${entry.script}: undeclared static import ${path}`)
    }
  }
  assert.deepEqual(missingGeneratorChecks(discovered, readFileSync(resolve(root, ".github/workflows/slop.yml"), "utf8")), [])
  const sample = { version: 1, generators: [{ script: "gen-a.mjs", directInputs: ["source.mjs"], outputs: ["out.json"] }] }
  const isPresent = (path) => ["gen-a.mjs", "source.mjs", "out.json"].includes(path)
  assert.deepEqual(validateManifest(sample, ["gen-a.mjs"], isPresent), [])
  for (const broken of [
    { version: 1, generators: [] },
    { version: 1, generators: [sample.generators[0], sample.generators[0]] },
    { version: 1, generators: [{ ...sample.generators[0], outputs: ["../escape"] }] },
    { version: 1, generators: [{ ...sample.generators[0], outputs: ["missing"] }] },
  ]) assert.notDeepEqual(validateManifest(broken, ["gen-a.mjs"], isPresent), [])
  console.log(`generator manifest: ${manifest.generators.length} scripts, ${manifest.generators.reduce((n, e) => n + e.outputs.length, 0)} outputs; inventory, safe paths and literal CI steps checked`)
}
