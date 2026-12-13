import { createHash } from "node:crypto"

export const WILD_SPLIT_SEED = "wild-shape-v1"

function stableKey(seed, id) {
  return createHash("sha256").update(`${seed}:${id}`).digest("hex")
}

export function splitEntries(entries, keyFn = () => "all", seed = WILD_SPLIT_SEED) {
  const strata = new Map()
  for (const entry of entries) {
    const key = String(keyFn(entry) ?? "all")
    if (!strata.has(key)) strata.set(key, [])
    strata.get(key).push(entry)
  }
  const assignments = new Map()
  for (const key of [...strata.keys()].sort()) {
    const ordered = strata.get(key).sort((a, b) => stableKey(seed, a.id).localeCompare(stableKey(seed, b.id)) || a.id.localeCompare(b.id))
    ordered.forEach((entry, index) => assignments.set(entry.id, index % 2 === 0 ? "dev" : "holdout"))
  }
  return entries.map((entry) => ({ ...entry, wildSplit: assignments.get(entry.id) ?? "dev" }))
}

export function splitCounts(entries) {
  const out = { dev: 0, holdout: 0 }
  for (const entry of entries) out[entry.wildSplit] = (out[entry.wildSplit] ?? 0) + 1
  return out
}

export function prStrataKey(entry) {
  return [entry.register ?? "unknown", entry.lang ?? "unknown", entry.wild?.agent ?? "human"].join("|")
}

export function documentStrataKey(entry) {
  return [entry.register ?? "unknown", entry.lang ?? "unknown"].join("|")
}
