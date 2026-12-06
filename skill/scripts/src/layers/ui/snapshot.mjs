import { readAuxText, writeAuxText } from "../../ops/file-state/aux-text.mjs"
import { parseUnambiguousJson } from "../../gate/json.mjs"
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
  const entries = Object.create(null)
  let total = 0
  if (files.length > 10000) throw new Error("UI snapshot exceeds 10000 files")
  for (const file of files) {
    const text = readScannable(file)
    if (text === null) continue
    total += Buffer.byteLength(text, "utf8")
    if (total > 256 * 1024 * 1024) throw new Error("UI snapshot source exceeds 256 MiB")
    const rel = toRel(root, file)
    if (/\.(?:css|scss|svg)$/i.test(rel)) continue
    entries[rel] = extractWiringFromText(rel, text)
  }
  return { version: 1, files: entries }
}

export function writeUiSnapshot(outPath, snapshot) {
  const text = JSON.stringify(snapshot, null, 2) + "\n"
  validateSnapshot(parseUnambiguousJson(text))
  const input = readAuxText(outPath, "UI snapshot")
  if (input !== null) validateSnapshot(parseUnambiguousJson(input.text))
  writeAuxText(outPath, input, text, "UI snapshot", 0o666)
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

function validateSnapshot(value) {
  const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v)
  const strings = (v) => Array.isArray(v) && v.every((item) => typeof item === "string")
  if (!object(value) || value.version !== 1 || !object(value.files) || Object.keys(value.files).length > 10000) throw new Error("invalid UI snapshot format")
  for (const [rel, file] of Object.entries(value.files)) {
    if (!object(file) || file.rel !== rel || !strings(file.links) || !strings(file.fields) || !strings(file.headings) || !strings(file.buttons) || !object(file.handlers)) throw new Error("invalid UI snapshot entry")
    if (Object.values(file.handlers).some((n) => !Number.isSafeInteger(n) || n < 0)) throw new Error("invalid UI snapshot handler count")
  }
  return value
}

export function loadUiSnapshot(snapPath) {
  const input = readAuxText(snapPath, "UI snapshot")
  if (input === null) throw new Error("UI snapshot is missing")
  return validateSnapshot(parseUnambiguousJson(input.text))
}
