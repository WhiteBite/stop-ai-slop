// globalThis["it"]/["expect"] hide the callee in a blanked string; constant runner names are re-exposed in place
const GLOBALTHIS_COMPUTED_RE = /\bglobalThis\s*(?:\?\s*\.\s*)?\[\s*(['"`])\s*\1\s*\]/g
const RUNNER_EXPOSE_NAMES = new Set(["describe", "context", "suite", "it", "specify", "test", "fit", "ftest", "fdescribe", "xit", "xdescribe", "xtest", "expect"])

export function exposeGlobalThisComputedNames(text, out) {
  const scan = out.join("")
  GLOBALTHIS_COMPUTED_RE.lastIndex = 0
  let m
  while ((m = GLOBALTHIS_COMPUTED_RE.exec(scan)) !== null) {
    const quoteAt = m.index + m[0].indexOf(m[1])
    if (text[quoteAt] !== m[1]) continue
    let j = quoteAt + 1
    let name = ""
    let clean = true
    while (j < text.length && text[j] !== m[1] && text[j] !== "\n") {
      if (text[j] === "\\") { clean = false; break }
      name += text[j]
      j++
    }
    if (!clean || text[j] !== m[1] || !RUNNER_EXPOSE_NAMES.has(name)) continue
    for (let k = m.index; k < m.index + m[0].length; k++) if (out[k] !== "\n") out[k] = " "
    for (let k = quoteAt + 1; k < j; k++) out[k] = text[k]
  }
}

// constant string expressions in computed access: literals, parentheses, `+` concatenation; anything else is dynamic
export function evalConstStringExpr(src) {
  let pos = 0
  const skipWs = () => { while (pos < src.length && /\s/.test(src[pos])) pos++ }
  const parseAtom = () => {
    skipWs()
    const c = src[pos]
    if (c === "(") {
      pos++
      const v = parseExpr()
      skipWs()
      if (src[pos] !== ")") return null
      pos++
      return v
    }
    if (c === '"' || c === "'" || c === "`") {
      let j = pos + 1
      let out = ""
      while (j < src.length && src[j] !== c) {
        if (src[j] === "\n" && c !== "`") return null
        if (src[j] === "\\") {
          const simple = { n: "\n", t: "\t", r: "\r", "\\": "\\", "'": "'", '"': '"', "`": "`", "0": "\0" }
          const nx = src[j + 1]
          if (nx === "x" && /^[0-9A-Fa-f]{2}$/.test(src.slice(j + 2, j + 4))) {
            out += String.fromCharCode(parseInt(src.slice(j + 2, j + 4), 16))
            j += 4
            continue
          }
          if (nx === "u" && /^[0-9A-Fa-f]{4}$/.test(src.slice(j + 2, j + 6))) {
            out += String.fromCharCode(parseInt(src.slice(j + 2, j + 6), 16))
            j += 6
            continue
          }
          if (!(nx in simple)) return null
          out += simple[nx]
          j += 2
          continue
        }
        if (c === "`" && src[j] === "$" && src[j + 1] === "{") return null
        out += src[j]
        j++
      }
      if (j >= src.length) return null
      pos = j + 1
      return out
    }
    return null
  }
  const parseExpr = () => {
    let v = parseAtom()
    if (v === null) return null
    for (;;) {
      skipWs()
      if (src[pos] === "+") {
        pos++
        const r = parseAtom()
        if (r === null) return null
        v += r
        continue
      }
      return v
    }
  }
  const result = parseExpr()
  skipWs()
  return result === null || pos !== src.length ? null : result
}

// scan-text data literal validator: blanked strings carry no interior quotes, so the grammar stays trivial
export function dataOnlyEnd(s, start) {
  let i = start
  while (i < s.length && /\s/.test(s[i])) i++
  const c = s[i]
  if (c === '"' || c === "'" || c === "`") {
    const close = s.indexOf(c, i + 1)
    return close === -1 ? -1 : close + 1
  }
  const kw = /^(?:true|false|null|undefined)(?![\w$])/.exec(s.slice(i))
  if (kw !== null) return i + kw[0].length
  const num = /^[+-]?(?:\d[\d_]*(?:\.\d[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d+)?n?(?![\w$])/.exec(s.slice(i))
  if (num !== null) return i + num[0].length
  if (c === "[") {
    let j = i + 1
    for (;;) {
      while (j < s.length && /\s/.test(s[j])) j++
      if (s[j] === "]") return j + 1
      if (s[j] === ",") { j++; continue }
      if (s.slice(j, j + 3) === "...") return -1
      const end = dataOnlyEnd(s, j)
      if (end === -1) return -1
      j = end
      while (j < s.length && /\s/.test(s[j])) j++
      if (s[j] === ",") { j++; continue }
      if (s[j] === "]") return j + 1
      return -1
    }
  }
  if (c === "{") {
    let j = i + 1
    for (;;) {
      while (j < s.length && /\s/.test(s[j])) j++
      if (s[j] === "}") return j + 1
      if (s.slice(j, j + 3) === "...") return -1
      const keyEnd = dataOnlyEnd(s, j)
      let afterKey = keyEnd
      if (keyEnd === -1) {
        const ident = /^[A-Za-z_$][\w$]*/.exec(s.slice(j))
        if (ident === null) return -1
        afterKey = j + ident[0].length
      }
      let k = afterKey
      while (k < s.length && /\s/.test(s[k])) k++
      if (s[k] !== ":") return -1
      const valEnd = dataOnlyEnd(s, k + 1)
      if (valEnd === -1) return -1
      j = valEnd
      while (j < s.length && /\s/.test(s[j])) j++
      if (s[j] === ",") { j++; continue }
      if (s[j] === "}") return j + 1
      return -1
    }
  }
  return -1
}
