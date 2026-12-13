import { execFile, execFileSync } from "node:child_process"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)
export const WORD_RE = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu

export function inferLanguage(text) {
  const letters = text.match(/[\p{L}]/gu) ?? []
  const cyrillic = (text.match(/[\u0400-\u04ff]/g) ?? []).length
  const cjk = (text.match(/[\u3040-\u30ff\u3400-\u9fff]/g) ?? []).length
  if (letters.length > 0 && cyrillic / letters.length > 0.25) return "ru"
  if (letters.length > 0 && cjk / letters.length > 0.12) return "other"
  const lower = ` ${text.toLowerCase()} `
  const count = (re) => (lower.match(re) ?? []).length
  const english = count(/\b(?:the|and|with|for|this|that|you|your|are|is|to|of|in|on|an?)\b/g)
  const romance = count(/\b(?:o|os|as|de|para|com|que|uma|em|não|este|esta|é|el|la|los|las|una|en|es|le|les|des|une|est)\b/g)
  if (english < 15 && romance > english * 1.5) return "other"
  return "en"
}

export function ghJson(args) {
  return JSON.parse(execFileSync("gh", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }))
}

export async function ghJsonAsync(args) {
  const { stdout } = await execFileAsync("gh", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 })
  return JSON.parse(stdout)
}

export function searchEndpoint(query, perPage) {
  const params = new URLSearchParams({ q: query, per_page: String(perPage) })
  return `search/code?${params}`
}

export async function ensureSearchBudget(needed) {
  const limits = ghJson(["api", "rate_limit"])
  const search = limits.resources.search
  if (search.remaining >= needed) return
  const waitMs = Math.max(1000, search.reset * 1000 - Date.now() + 1500)
  console.log(`search budget ${search.remaining}/${needed}; waiting ${Math.ceil(waitMs / 1000)}s`)
  await new Promise((resolve) => setTimeout(resolve, waitMs))
}

export function parseBlobUrl(url) {
  const match = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/blob\/([0-9a-f]{40})\/(.+)$/.exec(url)
  if (!match) return null
  return { repo: match[1], ref: match[2], path: decodeURIComponent(match[3]) }
}

export function rawUrlFor(blob) {
  const path = blob.path.split("/").map(encodeURIComponent).join("/")
  return `https://raw.githubusercontent.com/${blob.repo}/${blob.ref}/${path}`
}

export async function fetchText(url, maxBytes = 700000) {
  const res = await fetch(url, { headers: { "user-agent": "stop-ai-slop-wild-corpus" }, signal: AbortSignal.timeout(25000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const text = await res.text()
  if (text.length > maxBytes) throw new Error(`too large (${text.length} chars)`)
  if (text.includes("\u0000")) throw new Error("binary-looking content")
  return text
}

export function wordCount(text) {
  return (text.match(WORD_RE) ?? []).length
}

export function normalizeLines(text) {
  return text.replace(/\r\n?/g, "\n").split("\n").map((line) => line.replace(/[\t ]+$/g, ""))
}

function fenceStates(lines) {
  const states = []
  let inFence = false
  for (const line of lines) {
    states.push(inFence)
    if (/^\s*(?:`{3,}|~{3,})/.test(line)) inFence = !inFence
  }
  return states
}

export const ARTIFACT_PATTERNS = [
  { type: "chat-closing-residue", re: /\bi hope this helps!?\b/i },
  { type: "ai-language-model", re: /as an ai language model\b/i },
  { type: "chatgpt-share-url", re: /utm_source=chatgpt\.com/i },
  { type: "oaicite", re: /【oaicite/i },
  { type: "chat-opening-residue", re: /certainly!?\s+here(?:'s| is| are)\b/i },
  { type: "ai-attribution", re: /(?:generated|written|created|built|drafted)(?:\s+\w+){0,2}\s+(?:by|with|using)\s+(?:chatgpt|openai|claude|github copilot|copilot|cursor|gemini|v0(?:\.dev)?(?![\d.])|bolt|lovable)\b/i },
  { type: "ru-chat-opening-residue", re: /конечно!?\s*[,!]?\s*вот/i },
  { type: "ru-chat-closing-residue", re: /надеюсь,\s*это поможет[!.,]?\s*(?:если|дайте знать|обращайтесь)/i },
]

export function findArtifacts(lines) {
  const fences = fenceStates(lines)
  const out = []
  lines.forEach((line, index) => {
    for (const pattern of ARTIFACT_PATTERNS) {
      if (!pattern.re.test(line)) continue
      out.push({ type: pattern.type, line: index + 1, inFence: fences[index], excerpt: line.trim().slice(0, 240) })
    }
  })
  return out
}

export function makeExcerpt(lines, focusLine = 0, maxChars = 11000) {
  let selected
  if (lines.length <= 130) {
    selected = [...lines]
  } else {
    const focus = Math.max(0, focusLine - 1)
    const headEnd = Math.min(lines.length, 72)
    const focusStart = Math.max(0, focus - 22)
    const focusEnd = Math.min(lines.length, focus + 32)
    selected = lines.slice(0, headEnd)
    if (focusStart >= headEnd) {
      selected.push("[...]")
      selected.push(...lines.slice(focusStart, focusEnd))
    } else if (focusEnd > headEnd) {
      selected.push(...lines.slice(headEnd, focusEnd))
    }
    if (focusEnd < lines.length) selected.push("[...]")
  }
  let total = 0
  const capped = []
  for (const line of selected) {
    if (total + line.length + 1 > maxChars) break
    capped.push(line)
    total += line.length + 1
  }
  if (capped.length < selected.length && capped.at(-1) !== "[...]") capped.push("[...]")
  while (capped.length > 0 && capped.at(-1) === "") capped.pop()
  return capped
}

export function proseLineCount(lines) {
  return lines.filter((line) => {
    const trimmed = line.trim()
    return trimmed.length >= 80 && !trimmed.startsWith("#") && !trimmed.startsWith("|") && !trimmed.startsWith("-") && !trimmed.startsWith("*") && !trimmed.startsWith("http")
  }).length
}

export function compactOperationalText(text, maxChars = 8000) {
  const lines = normalizeLines(text)
    .filter((line) => !/devin-review-badge|<picture>|<source media=|<img src=/.test(line))
    .map((line) => line.replace(/<a href="([^"]+)"[^>]*>(.*?)<\/a>/g, "$2"))
  const out = []
  let blank = 0
  let total = 0
  for (const line of lines) {
    blank = line.trim() === "" ? blank + 1 : 0
    if (blank > 1 || total + line.length + 1 > maxChars) continue
    out.push(line)
    total += line.length + 1
  }
  while (out.length > 0 && out.at(-1).trim() === "") out.pop()
  return out
}

export async function mapPool(items, worker, size = 5) {
  const out = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const index = next++
      out[index] = await worker(items[index], index)
    }
  }))
  return out
}

export function countBy(entries, fn) {
  const counts = {}
  for (const entry of entries) {
    const key = fn(entry)
    counts[key] = (counts[key] ?? 0) + 1
  }
  return Object.fromEntries(Object.entries(counts).sort())
}
