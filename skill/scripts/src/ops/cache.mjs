import { resolve } from "node:path"
import { SECURITY_RULES, RULES } from "../rules.mjs"
import { toRel } from "../runtime/paths.mjs"
import { PROFILES, PROSE_PROFILES, profileFor } from "../profiles.mjs"
import { detectCommentSlop } from "../detect.mjs"
import { readScannableSnapshot } from "../runtime/diskio.mjs"
import { assertScanCount, countScanBytes } from "../runtime/git.mjs"
import { isGeneratedFile } from "../generated.mjs"

// Private, process-local LRU; never read or write a cache file.
const MAX_ENTRIES = 256
const MAX_CACHE_BYTES = 8 * 1024 * 1024
const entries = new Map()
let retained = 0

function remember(key, text, serialized) {
  const size = (key.length + text.length + serialized.length) * 2
  const old = entries.get(key)
  if (old) { retained -= old.size; entries.delete(key) }
  if (size > MAX_CACHE_BYTES) return
  while (entries.size >= MAX_ENTRIES || retained + size > MAX_CACHE_BYTES) {
    const first = entries.keys().next().value
    retained -= entries.get(first).size
    entries.delete(first)
  }
  entries.set(key, { text, serialized, size })
  retained += size
}

export function scanFilesCached(files, root, options = null, genCtx = null) {
  assertScanCount(files)
  const findings = []
  let hits = 0, misses = 0, total = 0
  const policy = JSON.stringify([options?.maxLength ?? null, options?.ticketPattern ?? null, RULES.map((r) => [r.id, r.severity]), [...SECURITY_RULES].sort()])
  for (const file of files) {
    const input = readScannableSnapshot(file)
    total = countScanBytes(total, input.bytes)
    if (input.text === null) continue
    const text = input.text, rel = toRel(root, file)
    // Generated status is recomputed on every call; it may depend on changed metadata.
    const generated = isGeneratedFile(rel, text, genCtx)
    const profile = profileFor(file) ?? PROFILES.legacy
    const profileKey = JSON.stringify([profile, PROSE_PROFILES.has(profile)], (_key, value) => value instanceof RegExp ? { source: value.source, flags: value.flags } : value)
    const key = JSON.stringify([resolve(root), resolve(file), rel, policy, generated, profileKey])
    const prior = entries.get(key)
    let serialized
    if (prior && prior.text === text) {
      hits++
      entries.delete(key); entries.set(key, prior)
      serialized = prior.serialized
    } else {
      misses++
      const visible = detectCommentSlop(text.replaceAll("\r\n", "\n").split("\n"), profile, false, null, options)
      serialized = JSON.stringify((generated ? visible.filter((f) => SECURITY_RULES.has(f.rule)) : visible).map((v) => ({ rel, ...v })))
      remember(key, text, serialized)
    }
    // Returned findings cannot mutate the private cached result.
    for (const finding of JSON.parse(serialized)) findings.push(finding)
  }
  return { findings, hits, misses }
}
