import { makeClassify } from "../profiles.mjs"

export function stripQuotedLiterals(line) {
  let out = ""
  let quote = null
  let esc = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quote !== null) {
      if (esc) {
        esc = false
      } else if (ch === "\\") {
        esc = true
      } else if (ch === quote) {
        quote = null
        out += " "
      }
      continue
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch
      out += " "
    } else {
      out += ch
    }
  }
  return out
}

export function cutInlineComment(code, profile) {
  const prefixes = profile?.prefixes ?? []
  let cut = code.length
  if (prefixes.includes("/*")) {
    const i = code.indexOf("/*")
    if (i >= 0) cut = i
  }
  for (const marker of ["//", "#", "--"]) {
    if (!prefixes.includes(marker)) continue
    const i = code.indexOf(marker)
    if (i >= 0 && i < cut) cut = i
  }
  return code.slice(0, cut)
}

// string-kind view of the canonical classifier; "literal" marks YAML block-scalar content
export function makeLineClassifier(profile) {
  const classify = makeClassify(profile)
  return (raw) => {
    const cls = classify(raw)
    if (cls.literal === true) return "literal"
    if (cls.doc) return "doc"
    if (cls.comment) return "comment"
    return raw.trim() === "" ? "blank" : "code"
  }
}
