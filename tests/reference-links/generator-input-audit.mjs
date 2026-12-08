#!/usr/bin/env node
// Report-only audit: per-generator transitive import closure and literal file reads vs manifest declarations.
import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { readManifest, scriptFileReads } from "./generator-manifest.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url))
const manifest = readManifest()
const FROM_IMPORT = /^\s*(?:import|export)\s+[^\n]*?\s+from\s+["'](\.{1,2}\/[^"']+)["']/gm
const SIDE_IMPORT = /^\s*import\s+["'](\.{1,2}\/[^"']+)["']/gm
const CODE_EXT = /\.(?:m?js|cjs|ts|tsx|jsx|mts|cts)$/

const sourceCache = new Map()
function sourceOf(rel) {
  if (!sourceCache.has(rel)) {
    try { sourceCache.set(rel, readFileSync(resolve(root, rel), "utf8")) } catch { sourceCache.set(rel, null) }
  }
  return sourceCache.get(rel)
}
function importSpecs(rel) {
  const source = sourceOf(rel)
  if (source === null) return []
  const specs = []
  for (const re of [FROM_IMPORT, SIDE_IMPORT]) for (const m of source.matchAll(re)) specs.push(m[1])
  return specs
}
function resolveSpec(fromRel, spec) {
  const abs = resolve(root, dirname(fromRel), spec)
  const base = resolve(root, ".")
  if (!abs.startsWith(base + "\\") && !abs.startsWith(base + "/")) return null
  return abs.slice(base.length + 1).replaceAll("\\", "/")
}
// Full transitive static-import closure; only .mjs files are followed further.
function closureOf(script) {
  const seen = new Set([script]), queue = [script]
  while (queue.length > 0) {
    const rel = queue.shift()
    for (const spec of importSpecs(rel)) {
      const target = resolveSpec(rel, spec)
      if (target === null || seen.has(target)) continue
      seen.add(target)
      if (CODE_EXT.test(target)) queue.push(target)
    }
  }
  return seen
}
const readCache = new Map()
function readsOf(rel) {
  if (!readCache.has(rel)) readCache.set(rel, scriptFileReads(root, rel))
  return readCache.get(rel)
}

let generatorsWithGaps = 0, totalUndeclaredModules = 0, totalUndeclaredReads = 0
for (const entry of manifest.generators) {
  const declared = new Set([...entry.directInputs, ...entry.outputs, entry.script])
  const closure = closureOf(entry.script)
  const undeclaredModules = [...closure].filter((p) => !declared.has(p) && p !== entry.script).sort()
  const undeclaredReads = new Set()
  for (const rel of closure) {
    if (!rel.endsWith(".mjs")) continue
    for (const read of readsOf(rel)) if (!declared.has(read) && read !== rel) undeclaredReads.add(read)
  }
  const dataReads = [...undeclaredReads].filter((p) => !CODE_EXT.test(p)).sort()
  const codeReads = [...undeclaredReads].filter((p) => CODE_EXT.test(p)).sort()
  if (undeclaredModules.length > 0 || undeclaredReads.size > 0) generatorsWithGaps++
  totalUndeclaredModules += undeclaredModules.length
  totalUndeclaredReads += undeclaredReads.size
  console.log(`${entry.script}: closure ${closure.size} modules, undeclared ${undeclaredModules.length} (${undeclaredModules.filter((p) => CODE_EXT.test(p)).length} code, ${undeclaredModules.filter((p) => !CODE_EXT.test(p)).length} data); undeclared literal reads ${undeclaredReads.size}${dataReads.length ? ` [${dataReads.join(", ")}]` : ""}`)
}
console.log(`generator input audit: ${manifest.generators.length} generators, ${generatorsWithGaps} with undeclared transitive modules or literal reads; ${totalUndeclaredModules} undeclared closure modules, ${totalUndeclaredReads} undeclared literal reads (reads inside helpers with computed paths are not discovered)`)
