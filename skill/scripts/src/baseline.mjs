import { createHash } from "node:crypto"
import { join } from "node:path"
import { readOptionalUtf8File } from "./ops/file-state/text-snapshot.mjs"

export function readBaselineSnapshot(root) {
  const label = "stop-ai-slop.baseline.txt"
  const input = readOptionalUtf8File(join(root, label), label)
  if (!input) return { snapshot: null, baseline: parseBaselineText("") }
  const { snapshot, text } = input
  if (text.includes("\0")) throw new Error(`${label} contains NUL`)
  return { snapshot, baseline: parseBaselineText(text) }
}

export function loadBaseline(root) {
  return readBaselineSnapshot(root).baseline
}

export function parseBaselineText(text) {
  const baseline = { legacy: new Set(), fp: new Set(), fpRel: new Map() }
  let pendingKey = null
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim()
    if (t === "" || t.startsWith("#")) {
      pendingKey = null
      continue
    }
    if (t.startsWith("fp:")) {
      const fp = t.slice(3)
      baseline.fp.add(fp)
      // renderBaselineFile emits each rel:line key on the line before its fp:
      if (pendingKey !== null) {
        const rel = pendingKey.slice(0, pendingKey.lastIndexOf(":"))
        const rels = baseline.fpRel.get(fp)
        if (rels === undefined) baseline.fpRel.set(fp, new Set([rel]))
        else rels.add(rel)
      }
      pendingKey = null
      continue
    }
    if (/^.+:\d+$/.test(t)) {
      baseline.legacy.add(t)
      pendingKey = t
    } else {
      pendingKey = null
    }
  }
  return baseline
}

export function baselineKey(f) {
  return `${f.rel}:${f.lineNo}`
}

export function fingerprint(f) {
  return createHash("sha256")
    .update(f.rule + "\n" + f.lines.map((l) => l.trim()).join("\n"))
    .digest("hex")
    .slice(0, 16)
}

export function isBaselined(baseline, f) {
  if (baseline.fp.size > 0) return baseline.fp.has(fingerprint(f))
  return baseline.legacy.has(baselineKey(f))
}

export function maskBaselined(baseline, findings, fileScope = false) {
  if (baseline.fp.size === 0) return findings.filter((f) => !isBaselined(baseline, f))
  const pool = new Map()
  for (const p of baseline.fp) pool.set(p, (pool.get(p) ?? 0) + 1)
  return findings.filter((f) => {
    const p = fingerprint(f)
    // Single-file scans (post-tool hook) must not spend fingerprints owned by other files
    if (fileScope && !(baseline.fpRel?.get(p)?.has(f.rel) ?? false)) return true
    const left = pool.get(p) ?? 0
    if (left === 0) return true
    pool.set(p, left - 1)
    return false
  })
}

export function renderBaselineFile(findings) {
  const seen = new Set()
  const pairs = []
  for (const f of findings) {
    const key = baselineKey(f)
    const fp = fingerprint(f)
    if (seen.has(key + " " + fp)) continue
    seen.add(key + " " + fp)
    pairs.push([key, fp])
  }
  pairs.sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1))
  const lines = ["# slop-gate baseline v2: relpath:line + fp:<hash>"]
  for (const [key, fp] of pairs) lines.push(key, `fp:${fp}`)
  return { body: lines.join("\n") + "\n", count: pairs.length }
}
