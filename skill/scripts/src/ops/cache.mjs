import { resolve } from "node:path"
import { SECURITY_RULES, RULES } from "../rules.mjs"
import { PROSE_PROFILES } from "../profiles.mjs"
import { detectCommentSlop, detectSecuritySlop } from "../detect.mjs"
import { readScannableSnapshot } from "../runtime/diskio.mjs"
import { assertScanCount, countScanBytes, scanProfile, scanRel, scanWarnOnce } from "../runtime/git.mjs"
import { T } from "../runtime/i18n.mjs"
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
  let skippedOversize = 0, skippedNul = 0
  for (const file of files) {
    const input = readScannableSnapshot(file)
    total = countScanBytes(total, input.bytes)
    if (input.skipped === "oversize") skippedOversize++
    if (input.skipped === "nul") skippedNul++
    if (input.text === null) continue
    const text = input.text, rel = scanRel(root, file)
    // Generated status is recomputed on every call; it may depend on changed metadata.
    const generated = isGeneratedFile(rel, text, genCtx)
    const profile = scanProfile(file)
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
      const lines = text.replaceAll("\r\n", "\n").split("\n")
      const visible = generated ? detectSecuritySlop(lines, profile, false, null) : detectCommentSlop(lines, profile, false, null, options)
      serialized = JSON.stringify(visible.map((v) => ({ rel, ...v })))
      remember(key, text, serialized)
    }
    // Returned findings cannot mutate the private cached result.
    for (const finding of JSON.parse(serialized)) findings.push(finding)
  }
  if (skippedOversize > 0) scanWarnOnce("file-oversize-skipped", T("scanOversizeSkipped", skippedOversize))
  if (skippedNul > 0) scanWarnOnce("file-nul-skipped", T("scanNulSkipped", skippedNul))
  return { findings, hits, misses }
}
