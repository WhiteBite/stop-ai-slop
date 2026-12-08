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

const READ_CALL = /\b(?:readFileSync|readFile|openSync|createReadStream|existsSync|readdirSync|statSync|lstatSync|readAuxText)\s*\(\s*([^,\n)]+)/g
const NEW_URL = /new\s+URL\(\s*(["'`])([^"'`]*)\1\s*,\s*import\.meta\.url/g
const CONST_STRING = /\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*(["'`])([^"'`$]*)\2/g
const ROOT_FILE_URL = /\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*fileURLToPath\(\s*new\s+URL\(\s*(["'`])([^"'`]*)\2\s*,\s*import\.meta\.url\s*\)\s*\)/g
const ROOT_DIR_CALL = /\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*(?:resolve|join)\(\s*dirname\(\s*fileURLToPath\(\s*import\.meta\.url\s*\)\s*\)\s*((?:,\s*(["'`])([^"'`]*)\4)*)\s*\)/g

function repoPath(root, absolute) {
  const base = resolve(root, ".")
  const rel = absolute.startsWith(base + "\\") || absolute.startsWith(base + "/") ? absolute.slice(base.length + 1) : null
  if (rel === null || rel.includes("..")) return null
  return rel.replaceAll("\\", "/")
}

// Literal repo file reads only; computed paths and reads inside imported helpers stay undiscovered.
export function scriptFileReads(root, script) {
  const source = readFileSync(resolve(root, script), "utf8")
  const dir = resolve(root, dirname(script))
  const strings = new Map()
  const bases = new Map()
  for (const m of source.matchAll(CONST_STRING)) strings.set(m[1], m[3])
  for (const m of source.matchAll(ROOT_FILE_URL)) bases.set(m[1], resolve(dir, m[3]))
  for (const m of source.matchAll(ROOT_DIR_CALL)) {
    const parts = [...m[3].matchAll(/(["'`])([^"'`]*)\1/g)].map((p) => p[2])
    bases.set(m[1], resolve(dir, ...parts))
  }
  const found = new Set()
  const add = (absolute) => { const rel = repoPath(root, absolute); if (rel !== null) found.add(rel) }
  const literal = (text) => (/^["'`]/.test(text) ? text.slice(1, -1) : strings.get(text) ?? null)
  for (const m of source.matchAll(NEW_URL)) add(resolve(dir, m[2]))
  for (const m of source.matchAll(READ_CALL)) {
    const arg = m[1].trim()
    const urlArg = /^fileURLToPath\s*\(\s*new\s+URL\(/.test(arg)
    if (urlArg) continue
    const joinArg = /^(?:join|resolve)\s*\(\s*([A-Za-z_$][\w$]*)\s*,\s*(.+)\)$/.exec(arg)
    if (joinArg) {
      const base = bases.get(joinArg[1])
      const lit = literal(joinArg[2].trim())
      if (base !== undefined && lit !== null) add(resolve(base, lit))
      continue
    }
    const bare = literal(arg)
    if (bare !== null && bare !== "") {
      if (bare.startsWith(".")) add(resolve(dir, bare))
      else {
        const asRepo = resolve(root, bare)
        add(existsSyncFile(asRepo) ? asRepo : resolve(dir, bare))
      }
    }
  }
  return [...found].sort()
}
function existsSyncFile(path) { try { return lstatSync(path).isFile() } catch { return false } }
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
    for (const match of source.matchAll(/^\s*import\s+["'](\.{1,2}\/[^"']+)["']/gm)) {
      const path = resolve(root, dirname(entry.script), match[1]).slice(root.length).replaceAll("\\", "/")
      assert(entry.directInputs.includes(path), `${entry.script}: undeclared side-effect import ${path}`)
    }
    const declared = new Set([...entry.directInputs, ...entry.outputs])
    for (const path of scriptFileReads(root, entry.script)) {
      assert(declared.has(path), `${entry.script}: undeclared literal file read ${path}`)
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
