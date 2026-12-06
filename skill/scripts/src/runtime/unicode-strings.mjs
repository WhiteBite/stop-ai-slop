export function validUnicodeStrings(value) {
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

// Inspect escapes before JSON.parse drops earlier duplicate keys; JSON.parse still validates syntax.
export function validJsonUnicodeEscapes(text) {
  let inString = false
  for (let i = 0; i < text.length; i++) {
    if (!inString) {
      if (text[i] === '"') inString = true
      continue
    }
    if (text[i] === '"') { inString = false; continue }
    if (text[i] !== "\\") continue
    if (text[++i] !== "u") continue
    const hex = text.slice(i + 1, i + 5)
    if (!/^[0-9a-fA-F]{4}$/.test(hex)) continue
    const code = parseInt(hex, 16)
    i += 4
    if (code >= 0xdc00 && code <= 0xdfff) return false
    if (code >= 0xd800 && code <= 0xdbff) {
      if (text[i + 1] !== "\\" || text[i + 2] !== "u") return false
      const low = text.slice(i + 3, i + 7)
      if (!/^[0-9a-fA-F]{4}$/.test(low)) return false
      const lowCode = parseInt(low, 16)
      if (lowCode < 0xdc00 || lowCode > 0xdfff) return false
      i += 6
    }
  }
  return true
}
