import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, statSync } from "node:fs"
import { basename, join } from "node:path"
import { TextDecoder } from "node:util"
import { auditLogPath } from "../gate/audit.mjs"
import { gitToplevel } from "../runtime/git.mjs"
import { detectCommentSlop } from "../detect.mjs"
import { profileFor } from "../profiles.mjs"
import { T } from "../runtime/i18n.mjs"
import { sanitizeQuotedSnippet } from "../runtime/report.mjs"
import { RULE_BY_ID } from "../rules.mjs"

export const DETBENCH_FILENAME = "detbench-corpus.json"

export function detbenchCorpusPath(root) {
  return process.env.STOP_AI_SLOP_DETBENCH || join(root, DETBENCH_FILENAME)
}

export function detbenchLogPath() {
  return auditLogPath()
}

export function detbenchEntryFromFileFinding({ file, rule, text, ts }) {
  const lines = rule === "multi-line-comment" ? [text, text, text] : [text]
  return { file, lines, rule, ts }
}

const validEntry = (e) =>
  e !== null &&
  typeof e === "object" &&
  typeof e.file === "string" &&
  typeof e.rule === "string" &&
  Array.isArray(e.lines) &&
  e.lines.every((l) => typeof l === "string")

export function entryFires(entry) {
  if (!validEntry(entry)) return false
  const profile = profileFor(entry.file)
  if (!profile) return false
  const findings = detectCommentSlop(entry.lines, profile, false, null, null)
  return Array.isArray(findings) && findings.some((f) => f.rule === entry.rule)
}

export function mineAuditLog(logPath) {
  const raw = readFileSync(logPath, "utf8")
  const findings = []
  for (const line of raw.split(/\r?\n/)) {
    if (line.trim() === "") continue
    let event
    try {
      event = JSON.parse(line)
    } catch {
      continue
    }
    if (event?.verdict !== "blocked" || !Array.isArray(event.findings)) continue
    const file = typeof event.filePath === "string" ? basename(event.filePath) : null
    if (file === null) continue
    const ts = typeof event.ts === "string" ? event.ts.slice(0, 10) : null
    for (const f of event.findings) {
      if (f === null || typeof f !== "object") continue
      if (typeof f.text !== "string" || f.text.trim() === "" || typeof f.rule !== "string") continue
      findings.push({ file, rule: f.rule, text: f.text, ts })
    }
  }
  return findings
}

const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const entryKey = (e) => `${e.file}\n${e.rule}\n${e.lines.join("\n")}`

export function normalizeDetBench(entries) {
  const seen = new Map()
  for (const e of entries) {
    if (!validEntry(e)) continue
    const key = entryKey(e)
    if (!seen.has(key)) seen.set(key, e)
  }
  return [...seen.values()].sort((a, b) =>
    a.file !== b.file ? cmpStr(a.file, b.file) : a.rule !== b.rule ? cmpStr(a.rule, b.rule) : cmpStr(a.lines.join("\n"), b.lines.join("\n")),
  )
}

function validUnicodeStrings(value) {
  const stack = [value]
  while (stack.length > 0) {
    const item = stack.pop()
    if (typeof item === "string") {
      for (let i = 0; i < item.length; i++) {
        const code = item.charCodeAt(i)
        if (code >= 0xd800 && code <= 0xdbff) {
          const next = item.charCodeAt(++i)
          if (!(next >= 0xdc00 && next <= 0xdfff)) return false
        } else if (code >= 0xdc00 && code <= 0xdfff) return false
      }
    } else if (Array.isArray(item)) {
      for (const child of item) stack.push(child)
    } else if (item !== null && typeof item === "object") {
      for (const [key, child] of Object.entries(item)) stack.push(key, child)
    }
  }
  return true
}

const MAX_CORPUS_BYTES = 8 * 1024 * 1024
const MAX_CORPUS_ENTRIES = 20000

export function loadDetBenchCorpus(path) {
  let fd
  try {
    const stat = statSync(path)
    if (!stat.isFile() || stat.size > MAX_CORPUS_BYTES) return { corpus: null, missing: false }
    fd = openSync(path, "r")
    const opened = fstatSync(fd)
    if (!opened.isFile() || opened.size > MAX_CORPUS_BYTES) return { corpus: null, missing: false }
    const bytes = Buffer.allocUnsafe(MAX_CORPUS_BYTES + 1)
    let used = 0
    while (used < bytes.length) {
      const count = readSync(fd, bytes, used, bytes.length - used, null)
      if (count === 0) break
      used += count
    }
    if (used > MAX_CORPUS_BYTES) return { corpus: null, missing: false }
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, used))
    const parsed = JSON.parse(text)
    if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > MAX_CORPUS_ENTRIES || !validUnicodeStrings(parsed)) return { corpus: null, missing: false }
    if (!parsed.every((entry) => validEntry(entry) && RULE_BY_ID.has(entry.rule) && profileFor(entry.file))) return { corpus: null, missing: false }
    return { corpus: parsed, missing: false }
  } catch (error) {
    return { corpus: null, missing: error?.code === "ENOENT" }
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

export function cmdDetBench() {
  const root = gitToplevel(process.cwd())
  const path = detbenchCorpusPath(root)
  const { corpus, missing } = loadDetBenchCorpus(path)
  if (missing) {
    const message = T("detbenchMissing", sanitizeQuotedSnippet(path, 180))
    if (process.env.STOP_AI_SLOP_DETBENCH) {
      console.error(message)
      return 2
    }
    console.log(message)
    return 0
  }
  if (corpus === null) {
    console.error(`slop-gate: detbench: ${sanitizeQuotedSnippet(path, 180)} — invalid corpus (max 8 MiB, 1..20000 valid L1 entries)`)
    return 2
  }
  const perRule = new Map()
  let misses = 0
  for (const entry of corpus) {
    const ok = entryFires(entry)
    const stat = perRule.get(entry.rule) ?? { hit: 0, total: 0 }
    stat.total++
    if (ok) stat.hit++
    else {
      misses++
      console.error(T("detbenchMissLine", entry.rule, sanitizeQuotedSnippet(entry.file, 180)))
    }
    perRule.set(entry.rule, stat)
  }
  for (const [rule, stat] of [...perRule.entries()].sort((a, b) => cmpStr(a[0], b[0]))) {
    console.log(`${rule}: ${stat.hit}/${stat.total}`)
  }
  const hit = corpus.length - misses
  console.log(misses === 0 ? T("detbenchClean", corpus.length) : T("detbenchMiss", hit, misses))
  return misses === 0 ? 0 : 1
}
