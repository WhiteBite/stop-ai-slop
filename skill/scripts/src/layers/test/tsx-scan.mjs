function scanJsxNameEnd(deps, text, start) {
  const { idStartAt, scanWordEnd } = deps
  if (!idStartAt(text, start)) return -1
  let j = scanWordEnd(text, start)
  while (j < text.length && ["-", ".", ":"].includes(text[j])) {
    const sep = text[j]
    j++
    const partStart = j
    if (sep === "-" ? !/\d/.test(text[j] ?? "") && !idStartAt(text, j) : !idStartAt(text, j)) return -1
    j = scanWordEnd(text, partStart)
  }
  return j
}

function skipJsxWs(text, j) {
  while (j < text.length && /\s/.test(text[j])) j++
  return j
}

function scanJsxTypeArgsEnd(deps, text, start, blank = null) {
  const { scanJsQuotedEnd } = deps
  let j = start + 1
  let depth = 1
  while (j < text.length) {
    const c = text[j]
    if (c === '"' || c === "'") {
      const end = scanJsQuotedEnd(text, j, c)
      blank?.(j + 1, Math.max(j + 1, end - 1))
      j = end
      continue
    }
    if (c === "/" && text[j + 1] === "/") {
      const commentStart = j
      while (j < text.length && text[j] !== "\n") j++
      blank?.(commentStart, j)
      continue
    }
    if (c === "/" && text[j + 1] === "*") {
      const close = text.indexOf("*/", j + 2)
      if (close === -1) {
        blank?.(j, text.length)
        return -1
      }
      blank?.(j, close + 2)
      j = close + 2
      continue
    }
    if (c === "<") depth++
    else if (c === ">" && text[j - 1] !== "=") {
      depth--
      if (depth === 0) return j + 1
    }
    j++
  }
  return -1
}

export function scanTsxCommaTypeParamsEnd(deps, text, start, blank = null) {
  const { idStartAt, scanWordEnd, decodeIdentifier } = deps
  let j = skipJsxWs(text, start + 1)
  if (!idStartAt(text, j)) return -1
  j = skipJsxWs(text, scanWordEnd(text, j))
  if (text[j] === ",") return scanJsxTypeArgsEnd(deps, text, start, blank)
  if (!idStartAt(text, j)) return -1
  const constraintEnd = scanWordEnd(text, j)
  if (decodeIdentifier(text, j, constraintEnd) !== "extends") return -1
  const probeEnd = scanJsxTypeArgsEnd(deps, text, start, null)
  if (probeEnd === -1 || text[skipJsxWs(text, probeEnd)] !== "(") return -1
  return scanJsxTypeArgsEnd(deps, text, start, blank)
}

function scanJsxExpressionEnd(deps, text, open, blank, uncertainAt, tsx, problemAt, ts = false) {
  const { scanJsInterpolationEnd } = deps
  return scanJsInterpolationEnd(text, open + 1, uncertainAt, tsx, problemAt, blank, ts)
}

export function scanJsxElementEnd(deps, text, start, blank, uncertainAt, tsx, problemAt, depth = 0, ts = false) {
  const { idStartAt, scanJsQuotedEnd } = deps
  let failed = false
  const fail = (offset) => {
    if (!failed) uncertainAt?.(offset, "tsx-angle")
    failed = true
    return -1
  }
  if (depth > 256) return fail(start)
  let j = start + 1
  let name = ""
  let selfClosed = false
  if (text[j] === ">") {
    j++
  } else {
    const nameEnd = scanJsxNameEnd(deps, text, j)
    if (nameEnd === -1) return fail(j)
    name = text.slice(j, nameEnd)
    j = nameEnd
    if (text[j] === "<") {
      const typeArgsEnd = scanJsxTypeArgsEnd(deps, text, j, blank)
      if (typeArgsEnd === -1) return fail(j)
      j = typeArgsEnd
    }
    while (j < text.length) {
      j = skipJsxWs(text, j)
      if (text[j] === "/" && text[j + 1] === ">") {
        selfClosed = true
        j += 2
        break
      }
      if (text[j] === ">") {
        j++
        break
      }
      if (text[j] === "{") {
        const end = scanJsxExpressionEnd(deps, text, j, blank, uncertainAt, tsx, problemAt, ts)
        if (end === -1) return fail(j)
        j = end
        continue
      }
      const attrEnd = scanJsxNameEnd(deps, text, j)
      if (attrEnd === -1) return fail(j)
      j = skipJsxWs(text, attrEnd)
      if (text[j] !== "=") continue
      j = skipJsxWs(text, j + 1)
      if (text[j] === '"' || text[j] === "'") {
        const end = scanJsQuotedEnd(text, j, text[j])
        if (text[end - 1] !== text[j]) return fail(j)
        blank?.(j + 1, Math.max(j + 1, end - 1))
        j = end
        continue
      }
      if (text[j] === "{") {
        const end = scanJsxExpressionEnd(deps, text, j, blank, uncertainAt, tsx, problemAt, ts)
        if (end === -1) return fail(j)
        j = end
        continue
      }
      return fail(j)
    }
  }
  if (selfClosed) return { end: j }
  if (j >= text.length) return fail(start)
  let textStart = j
  while (j < text.length) {
    if (text[j] === "{") {
      blank?.(textStart, j)
      const end = scanJsxExpressionEnd(deps, text, j, blank, uncertainAt, tsx, problemAt, ts)
      if (end === -1) return fail(j)
      j = end
      textStart = j
      continue
    }
    if (text[j] === "<") {
      blank?.(textStart, j)
      if (text[j + 1] === "/") {
        let close = j + 2
        let closeName = ""
        if (text[close] !== ">") {
          const closeEnd = scanJsxNameEnd(deps, text, close)
          if (closeEnd === -1) return fail(j)
          closeName = text.slice(close, closeEnd)
          close = closeEnd
        }
        close = skipJsxWs(text, close)
        if (text[close] !== ">") return fail(j)
        if (closeName !== name) return fail(j)
        return { end: close + 1 }
      }
      if (text[j + 1] === ">" || idStartAt(text, j + 1)) {
        const child = scanJsxElementEnd(deps, text, j, blank, uncertainAt, tsx, problemAt, depth + 1, ts)
        if (child === -1) return -1
        j = child.end
        textStart = j
        continue
      }
      return fail(j)
    }
    j++
  }
  return fail(start)
}

