import { validJsonUnicodeEscapes, validUnicodeStrings } from "../runtime/unicode-strings.mjs"

// Validate syntax first, then scan keys before JSON.parse's last-key-wins semantics can hide ambiguity.
export function parseUnambiguousJson(text) {
  if (!validJsonUnicodeEscapes(text)) throw new Error("invalid JSON Unicode escape")
  const value = JSON.parse(text)
  const pending = [value]
  let visited = 0
  while (pending.length > 0) {
    if (++visited > 100000) throw new Error("JSON exceeds 100000 values")
    const item = pending.pop()
    if (typeof item === "string") {
      if (!validUnicodeStrings(item) || item.includes("\0")) throw new Error("invalid JSON string")
    } else if (typeof item === "number" && !Number.isFinite(item)) throw new Error("invalid JSON number")
    else if (Array.isArray(item)) {
      if (visited + pending.length + item.length > 100000) throw new Error("JSON exceeds 100000 values")
      for (const child of item) pending.push(child)
    } else if (item !== null && typeof item === "object") {
      for (const [key, child] of Object.entries(item)) {
        if (!validUnicodeStrings(key) || key.includes("\0")) throw new Error("invalid JSON key")
        pending.push(child)
        if (visited + pending.length > 100000) throw new Error("JSON exceeds 100000 values")
      }
    }
  }
  const stack = []
  let keysSeen = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '"') {
      const start = i++
      for (; i < text.length; i++) {
        if (text[i] === "\\") i++
        else if (text[i] === '"') break
      }
      let next = i + 1
      while (next < text.length && /\s/.test(text[next])) next++
      if (text[next] === ":") {
        if (++keysSeen > 100000) throw new Error("JSON exceeds 100000 keys")
        const keys = stack[stack.length - 1], key = JSON.parse(text.slice(start, i + 1))
        if (!(keys instanceof Set)) throw new Error("invalid JSON object")
        if (keys.has(key)) throw new Error("duplicate JSON key")
        keys.add(key)
      }
    } else if (ch === "{" || ch === "[") {
      stack.push(ch === "{" ? new Set() : null)
      if (stack.length > 64) throw new Error("JSON exceeds depth 64")
    } else if (ch === "}" || ch === "]") stack.pop()
  }
  return value
}

export function parseHookObject(text) {
  const parsed = parseUnambiguousJson(text)
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("hook payload must be a JSON object")
  return parsed
}
