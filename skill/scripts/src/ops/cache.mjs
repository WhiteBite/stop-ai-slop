import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { SECURITY_RULES } from "../rules.mjs"
import { toRel } from "../runtime/paths.mjs"
import { PROFILES, profileFor } from "../profiles.mjs"
import { detectCommentSlop } from "../detect.mjs"
import { readScannable } from "../runtime/diskio.mjs"
import { isGeneratedFile } from "../generated.mjs"
import { packageVersion } from "../runtime/version.mjs"

const CACHE_SCHEMA = 1

function defaultCachePath(root) {
  if (process.env.STOP_AI_SLOP_CACHE_PATH) return process.env.STOP_AI_SLOP_CACHE_PATH
  const hash = createHash("sha256").update(resolve(root || process.cwd())).digest("hex").slice(0, 12)
  return join(tmpdir(), `stop-ai-slop-cache-${hash}.json`)
}

function configFingerprint(options, genCtx) {
  const version = (() => {
    try {
      return packageVersion()
    } catch {
      return "0.0.0"
    }
  })()
  return createHash("sha256")
    .update(
      JSON.stringify({
        schema: CACHE_SCHEMA,
        version,
        maxLength: options?.maxLength ?? null,
        ticketPattern: options?.ticketPattern ?? null,
        cfgPaths: genCtx?.cfgPaths ?? [],
        scanGenerated: genCtx?.scanGenerated ?? false,
      }),
    )
    .digest("hex")
    .slice(0, 16)
}

export function loadScanCache(root, key, cachePath = defaultCachePath(root)) {
  try {
    const parsed = JSON.parse(readFileSync(cachePath, "utf8"))
    if (parsed && parsed.key === key && typeof parsed.entries === "object" && parsed.entries !== null) {
      return { path: cachePath, key, entries: parsed.entries }
    }
  } catch {
    return { path: cachePath, key, entries: {} }
  }
  return { path: cachePath, key, entries: {} }
}

export function saveScanCache(cache) {
  try {
    mkdirSync(dirname(cache.path), { recursive: true })
    writeFileSync(cache.path, JSON.stringify({ key: cache.key, entries: cache.entries }))
    return true
  } catch {
    return false
  }
}

export function scanFilesCached(files, root, options = null, genCtx = null, cacheOpts = {}) {
  const key = configFingerprint(options, genCtx)
  const cache = loadScanCache(root, key, cacheOpts.cachePath)
  const nextEntries = {}
  const findings = []
  let hits = 0
  let misses = 0

  for (const file of files) {
    const st = statSync(file, { throwIfNoEntry: false })
    if (!st || !st.isFile()) continue
    const rel = toRel(root, file)
    const prev = cache.entries[rel]
    if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size && Array.isArray(prev.findings)) {
      hits++
      nextEntries[rel] = prev
      for (const f of prev.findings) findings.push(f)
      continue
    }
    misses++
    const text = readScannable(file)
    if (text === null) continue
    const visible = detectCommentSlop(text.replaceAll("\r\n", "\n").split("\n"), profileFor(file) ?? PROFILES.legacy, false, null, options)
    const fileFindings = (isGeneratedFile(rel, text, genCtx) ? visible.filter((f) => SECURITY_RULES.has(f.rule)) : visible).map((v) => ({
      rel,
      ...v,
    }))
    nextEntries[rel] = { mtimeMs: st.mtimeMs, size: st.size, findings: fileFindings }
    for (const f of fileFindings) findings.push(f)
  }

  cache.entries = nextEntries
  saveScanCache(cache)
  return { findings, hits, misses }
}
