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
