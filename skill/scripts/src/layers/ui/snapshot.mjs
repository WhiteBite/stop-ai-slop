import { readFileSync, writeFileSync } from "node:fs"
import { toRel } from "../../runtime/paths.mjs"
import { readScannable } from "../../runtime/diskio.mjs"

export const HREF_RE = /<(?:a|Link)\b[^>]*\b(?:href|to)\s*=\s*["'{]([^"'}\n]+)["'}]/gi
export const FORM_FIELD_RE = /<(?:input|textarea|select)\b([^>]*)>/gi
export const ATTR_NAME_RE = /\b(?:name|id|aria-label)\s*=\s*["']([^"']+)["']/i
export const HANDLER_RE = /\b(onClick|onSubmit|onChange|@click|@submit|onclick|onsubmit)\s*=/g
export const HEADING_RE = /<h([1-3])\b[^>]*>([^<]{2,120})<\/h\1>/gi
export const BUTTON_RE = /<button\b[^>]*>([^<]{1,80})<\/button>/gi

function normText(s) {
  return String(s).replace(/\s+/g, " ").trim()
}

export function extractWiringFromText(rel, text) {
  const links = new Set()
  const fields = new Set()
  const handlers = new Map()
  const headings = new Set()
  const buttons = new Set()

  for (const m of text.matchAll(HREF_RE)) {
    const href = m[1].trim()
    if (href !== "" && href !== "#") links.add(href)
  }
  for (const m of text.matchAll(FORM_FIELD_RE)) {
    const nameMatch = ATTR_NAME_RE.exec(m[1])
    if (nameMatch !== null) fields.add(nameMatch[1].trim())
  }
  for (const m of text.matchAll(HANDLER_RE)) {
    const k = m[1].toLowerCase()
    handlers.set(k, (handlers.get(k) ?? 0) + 1)
  }
  for (const m of text.matchAll(HEADING_RE)) {
    const h = normText(m[2])
    if (h !== "") headings.add(`h${m[1]}:${h}`)
  }
  for (const m of text.matchAll(BUTTON_RE)) {
    const b = normText(m[1])
    if (b !== "") buttons.add(b)
  }

  return {
    rel,
    links: [...links].sort(),
    fields: [...fields].sort(),
    handlers: Object.fromEntries([...handlers.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))),
    headings: [...headings].sort(),
    buttons: [...buttons].sort(),
  }
}

export function captureUiSnapshot(files, root) {
  const entries = {}
  for (const file of files) {
    const text = readScannable(file)
    if (text === null) continue
    const rel = toRel(root, file)
    if (/\.(?:css|scss|svg)$/i.test(rel)) continue
    entries[rel] = extractWiringFromText(rel, text)
  }
  return { version: 1, files: entries }
}

export function writeUiSnapshot(outPath, snapshot) {
  writeFileSync(outPath, JSON.stringify(snapshot, null, 2) + "\n")
}

export function compareUiSnapshots(beforeSnap, afterSnap) {
  const findings = []
  const afterFiles = afterSnap.files ?? {}
  const allAfterLinks = new Set(Object.values(afterFiles).flatMap((f) => f.links ?? []))
  const allAfterFields = new Set(Object.values(afterFiles).flatMap((f) => f.fields ?? []))
  const allAfterHeadings = new Set(Object.values(afterFiles).flatMap((f) => f.headings ?? []))
  const allAfterButtons = new Set(Object.values(afterFiles).flatMap((f) => f.buttons ?? []))

  for (const [rel, prev] of Object.entries(beforeSnap.files ?? {})) {
    const cur = afterFiles[rel]
    for (const href of prev.links ?? []) {
      if (!allAfterLinks.has(href)) {
        findings.push({ rel, rule: "ui/wiring-lost", severity: "error", lineNo: 1, lines: [href], reason: `link removed during redesign: ${href}` })
      }
    }
    for (const field of prev.fields ?? []) {
      if (!allAfterFields.has(field)) {
        findings.push({ rel, rule: "ui/wiring-lost", severity: "error", lineNo: 1, lines: [field], reason: `form field removed during redesign: ${field}` })
      }
    }
    for (const h of prev.headings ?? []) {
      if (!allAfterHeadings.has(h)) {
        findings.push({ rel, rule: "ui/wiring-lost", severity: "error", lineNo: 1, lines: [h], reason: `heading removed during redesign: ${h}` })
      }
    }
    for (const b of prev.buttons ?? []) {
      if (!allAfterButtons.has(b)) {
        findings.push({ rel, rule: "ui/wiring-lost", severity: "error", lineNo: 1, lines: [b], reason: `button removed during redesign: ${b}` })
      }
    }
    for (const [evt, count] of Object.entries(prev.handlers ?? {})) {
      const curCount = cur?.handlers?.[evt] ?? 0
      if (curCount < count) {
        findings.push({
          rel,
          rule: "ui/wiring-lost",
          severity: "error",
          lineNo: 1,
          lines: [evt],
          reason: `event handler "${evt}" count dropped from ${count} to ${curCount}`,
        })
      }
    }
  }
  return findings
}

export function loadUiSnapshot(snapPath) {
  const parsed = JSON.parse(readFileSync(snapPath, "utf8"))
  if (!parsed || typeof parsed !== "object" || typeof parsed.files !== "object") {
    throw new Error(`slop-gate: invalid UI snapshot format in ${snapPath}`)
  }
  return parsed
}
