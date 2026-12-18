import { contrastRatio, parseColor } from "./wcag.mjs"
import { buildProjectFixHint } from "./tokens.mjs"
import { resolveTailwindColorClass, tailwindFontSizePx, tailwindFontWeight } from "./tailwind-colors.mjs"
import { SCRIPT_STYLE_BLOCK_RE, COPY_TEXT_RE, HTML_TAG_STRIP_RE, TOKEN_HEX_RE, TOKEN_COLORFN_RE, TOKEN_CLASS_RE, TOKEN_QUOTED_RE, TOKEN_CSS_COMMENT_RE, TOKEN_JS_COMMENT_RE, TOKEN_CAMEL_PROP_RE, ROLE_ATTR_RE, FORM_INPUT_TYPE_RE, TAG_OPEN_RE, CLASS_ATTR_RE, CARD_EXCEPTION_RE } from "./patterns.mjs"

export function line_at_offset(text, offset) {
  let n = 0
  for (let i = 0; i < offset && i < text.length; i++) if (text.charCodeAt(i) === 10) n++
  return n
}

export function firstColorToken(val, cssVars) {
  const direct = parseColor(val, cssVars)
  if (direct !== null) return direct
  for (const tok of String(val).split(/\s+/)) {
    const c = parseColor(tok, cssVars)
    if (c !== null) return c
  }
  return null
}

export function parsePx(val) {
  const m = /^(\d+(?:\.\d+)?)px$/i.exec(String(val ?? "").trim())
  return m === null ? null : Number(m[1])
}

export function asStringMap(v) {
  if (v instanceof Map) return v
  if (Array.isArray(v)) return new Map(v)
  if (v !== null && typeof v === "object") return new Map(Object.entries(v))
  return new Map()
}

export function blankCssComments(text) {
  return String(text).replace(TOKEN_CSS_COMMENT_RE, (m) => m.replace(/[^\n]/g, " "))
}

export function uiColorLiterals(text) {
  const out = []
  for (const m of String(text).matchAll(TOKEN_HEX_RE)) out.push(m[0].toLowerCase())
  for (const m of String(text).matchAll(TOKEN_COLORFN_RE)) out.push(m[0].toLowerCase().replace(/\s+/g, " "))
  return out
}

export function iterDecls(body) {
  const out = []
  let pos = 0
  for (;;) {
    const semi = body.indexOf(";", pos)
    const end = semi === -1 ? body.length : semi
    const part = body.slice(pos, end)
    const colon = part.indexOf(":")
    if (colon !== -1) {
      const prop = part.slice(0, colon).trim().toLowerCase()
      const value = part.slice(colon + 1).trim()
      if (prop !== "" && value !== "") out.push({ prop, value, off: pos + colon + 1 })
    }
    if (semi === -1) break
    pos = semi + 1
  }
  return out
}

export function countNewlines(s) {
  let n = 0
  for (let i = 0; i < s.length; i++) if (s[i] === "\n") n++
  return n
}

export function lineStartOffset(text, offset) {
  const idx = text.lastIndexOf("\n", Math.max(0, offset - 1))
  return idx === -1 ? 0 : idx + 1
}

export function jsCommentBefore(text, offset) {
  const start = lineStartOffset(text, offset)
  return TOKEN_JS_COMMENT_RE.test(text.slice(start, offset))
}

export function stripClassVariants(cls) {
  if (cls.startsWith("!")) cls = cls.slice(1)
  const lb = cls.indexOf("[")
  const colon = cls.lastIndexOf(":")
  if (colon !== -1 && (lb === -1 || colon < lb)) return cls.slice(colon + 1)
  return cls
}

export function baseTailwindClass(raw) {
  let cls = String(raw).trim()
  if (cls.startsWith("!")) cls = cls.slice(1)
  if (cls === "") return null
  const lb = cls.indexOf("[")
  const colon = cls.lastIndexOf(":")
  if (colon !== -1 && (lb === -1 || colon < lb)) return null
  return cls
}

export function tailwindClassTokens(match) {
  const attr = match[1] ?? match[2] ?? match[3] ?? match[4] ?? ""
  const strings = match[4] !== undefined
    ? [...attr.matchAll(TOKEN_QUOTED_RE)].map((q) => q[1] ?? q[2] ?? q[3] ?? "")
    : [attr]
  const out = []
  for (const value of strings) out.push(...tailwindTokensFromValue(value))
  return out
}

export function singleTailwindColor(tokens, kind, projectCtx, cssVars) {
  const hits = []
  const seen = new Set()
  for (const cls of tokens) {
    if (seen.has(cls)) continue
    const color = resolveTailwindColorClass(cls, kind, projectCtx, cssVars)
    if (color !== null) {
      seen.add(cls)
      hits.push({ cls, color })
    }
  }
  return hits.length === 1 ? hits[0] : null
}

export function tailwindTokensFromValue(value) {
  const out = []
  for (const rawCls of String(value).split(/\s+/)) {
    const cls = baseTailwindClass(rawCls)
    if (cls !== null) out.push(cls)
  }
  return out
}

export function tailwindGradientBackground(tokens, projectCtx, cssVars) {
  for (const cls of tokens) {
    for (const prefix of ["from-", "via-", "to-"]) {
      if (!cls.startsWith(prefix)) continue
      const color = resolveTailwindColorClass(`bg-${cls.slice(prefix.length)}`, "bg", projectCtx, cssVars)
      if (color !== null) return { cls, color }
    }
  }
  return null
}

export function tailwindBackground(tokens, projectCtx, cssVars) {
  return singleTailwindColor(tokens, "bg", projectCtx, cssVars) ?? tailwindGradientBackground(tokens, projectCtx, cssVars)
}

export function checkTailwindContrastInClasses(scanText, push, projectCtx, cssVars) {
  for (const m of scanText.matchAll(TOKEN_CLASS_RE)) {
    const tokens = tailwindClassTokens(m)
    if (tokens.length === 0) continue
    const fg = singleTailwindColor(tokens, "text", projectCtx, cssVars)
    const bg = singleTailwindColor(tokens, "bg", projectCtx, cssVars)
    if (fg === null || bg === null) continue
    if ((bg.color.a ?? 1) < 1) continue
    const ratio = contrastRatio(fg.color, bg.color)
    if (ratio === null) continue
    const fontSize = tailwindFontSizePx(tokens)
    const fontWeight = tailwindFontWeight(tokens)
    const threshold = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700) ? 3.0 : 4.5
    if (ratio < threshold) {
      const fixHint = buildProjectFixHint("ui/wcag-contrast", projectCtx, null)
      push("ui/wcag-contrast", "error", line_at_offset(scanText, m.index), `tailwind contrast ${ratio.toFixed(2)}:1 < ${threshold}:1 (${fg.cls} on ${bg.cls})`, fixHint)
    }
  }
}

export function classHasLeaf(base, leaf) {
  if (base === leaf || base.endsWith("-" + leaf)) return true
  if (leaf.length <= 3 && base.length > leaf.length && base.endsWith(leaf)) {
    const before = base[base.length - leaf.length - 1]
    return before !== undefined && !/[A-Za-z0-9]/.test(before)
  }
  return false
}

export function tokenDriftCtx(projectCtx, localVars, rel) {
  if (projectCtx == null) return null
  const isTheme = (projectCtx.sources ?? []).includes(rel)
  const tokMap = asStringMap(projectCtx.tokens)
  const projVars = asStringMap(projectCtx.cssVars)
  const projNames = new Set([...tokMap.keys(), ...projVars.keys()])
  const values = []
  for (const e of tokMap.values()) {
    if (e !== null && typeof e === "object" && typeof e.value === "string") values.push(e.value)
  }
  for (const v of projVars.values()) values.push(String(v))
  const colorKeys = new Set()
  const dims = new Set()
  for (const v of values) {
    const c = parseColor(v, localVars)
    if (c !== null) colorKeys.add(`${c.r},${c.g},${c.b}`)
    const dm = /^(-?\d+(?:\.\d+)?)(px|rem)$/i.exec(v.trim())
    if (dm !== null) {
      const n = Math.abs(Number(dm[1])) * (dm[2].toLowerCase() === "rem" ? 16 : 1)
      dims.add(Math.round(n * 100))
    }
  }
  const leaves = new Set()
  for (const [name, e] of tokMap) {
    if (e === null || typeof e !== "object" || e.kind !== "tailwind") continue
    const parts = name.split(".")
    if (parts[0] === "tailwind" && parts.length > 2) leaves.add(parts.slice(2).join("-"))
  }
  const infra = (projectCtx.sources ?? []).length > 0 || projNames.size > 0
  return { isTheme, tokMap, projNames, colorKeys, dims, leaves, infra, tokenCount: projNames.size }
}

export function camelToKebab(prop) {
  return prop.replace(TOKEN_CAMEL_PROP_RE, "$1-$2").toLowerCase()
}

export function parseCssBlocks(text, baseLine = 0) {
  const blocks = []
  let depth = 0
  let headerStart = 0
  let bodyStart = -1
  let selector = ""
  let inComment = false
  for (let i = 0; i < text.length; i++) {
    if (inComment) {
      if (text[i] === "*" && text[i + 1] === "/") {
        inComment = false
        i++
      }
      continue
    }
    if (text[i] === "/" && text[i + 1] === "*") {
      inComment = true
      i++
      continue
    }
    if (text[i] === "{") {
      if (depth === 0) {
        selector = text.slice(headerStart, i).trim()
        bodyStart = i + 1
      }
      depth++
    } else if (text[i] === "}") {
      depth--
      if (depth === 0 && bodyStart !== -1) {
        const lineNo = baseLine + text.slice(0, bodyStart).split("\n").length
        const body = text.slice(bodyStart, i)
        if (/^@(?:media|supports|layer|container)\b/i.test(selector)) {
          blocks.push(...parseCssBlocks(body, lineNo - 1))
        } else if (!selector.startsWith("@")) {
          blocks.push({ selector, body, lineNo })
        }
        headerStart = i + 1
        bodyStart = -1
      } else if (depth < 0) {
        depth = 0
      }
    }
  }
  return blocks
}

export function parseDeclarations(body) {
  const props = new Map()
  for (const part of body.split(";")) {
    const colon = part.indexOf(":")
    if (colon === -1) continue
    const k = part.slice(0, colon).trim().toLowerCase()
    const v = part.slice(colon + 1).trim()
    if (k !== "" && v !== "") props.set(k, v)
  }
  return props
}

export function checkContrastBlock(props, lineNo, cssVars, push, projectCtx) {
  const rawFg = props.get("color")
  const rawBg = props.get("background-color") ?? props.get("background")
  if (!rawFg || !rawBg) return
  const fg = firstColorToken(rawFg, cssVars)
  const bg = firstColorToken(rawBg, cssVars)
  const ratio = contrastRatio(fg, bg)
  if (ratio === null) return
  const fontSize = parsePx(props.get("font-size")) ?? 16
  const weightRaw = props.get("font-weight") ?? "400"
  const isBold = weightRaw === "bold" || Number(weightRaw) >= 700
  const threshold = fontSize >= 24 || (fontSize >= 18.66 && isBold) ? 3.0 : 4.5
  if (ratio < threshold) {
    const fixHint = buildProjectFixHint("ui/wcag-contrast", projectCtx, null)
    push("ui/wcag-contrast", "error", lineNo - 1, `contrast ${ratio.toFixed(2)}:1 < ${threshold}:1 (${rawFg} on ${rawBg})`, fixHint)
  }
}

export function blankMarkupComments(lines) {
  const out = new Array(lines.length).fill("")
  let closeTok = null
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? ""
    let res = ""
    let pos = 0
    for (;;) {
      if (closeTok !== null) {
        const end = raw.indexOf(closeTok, pos)
        if (end === -1) {
          pos = raw.length
          break
        }
        res += " ".repeat(end + closeTok.length - pos)
        pos = end + closeTok.length
        closeTok = null
        continue
      }
      const c1 = raw.indexOf("<!--", pos)
      let c2 = raw.indexOf("/*", pos)
      while (c2 !== -1) {
        const prev = c2 === 0 ? "" : raw[c2 - 1]
        if (c2 === 0 || /[\s({[=;:,]/.test(prev)) break
        c2 = raw.indexOf("/*", c2 + 2)
      }
      const open = c1 === -1 ? c2 : c2 === -1 ? c1 : Math.min(c1, c2)
      if (open === -1) {
        res += raw.slice(pos)
        break
      }
      const isHtml = c1 !== -1 && c1 === open
      const openerLen = isHtml ? 4 : 2
      res += raw.slice(pos, open) + " ".repeat(openerLen)
      pos = open + openerLen
      const tok = isHtml ? "-->" : "*/"
      const end = raw.indexOf(tok, pos)
      if (end === -1) {
        closeTok = tok
        pos = raw.length
        break
      }
      res += " ".repeat(end + tok.length - pos)
      pos = end + tok.length
    }
    out[i] = res
  }
  return out
}

export function blankScriptStyleBlocks(text) {
  return String(text).replace(SCRIPT_STYLE_BLOCK_RE, (m) => m.replace(/[^\n]/g, " "))
}

// Length-preserving string blanking: fake markup inside quoted text must stay invisible to tag scans.
export function blankJsStringContents(text) {
  const chars = Array.from({ length: String(text).length }, (_, i) => String(text)[i])
  let quote = null
  let escaped = false
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]
    if (quote === null) {
      if (ch === '"' || ch === "'" || ch === "`") quote = ch
      continue
    }
    if (escaped) {
      escaped = false
      if (ch !== "\n") chars[i] = " "
      continue
    }
    if (ch === "\\") {
      escaped = true
      if (ch !== "\n") chars[i] = " "
      continue
    }
    if (ch === quote) {
      quote = null
      continue
    }
    if (ch !== "\n") chars[i] = " "
  }
  return chars.join("")
}

export function isStringBlankedAt(source, blanked, index) {
  return blanked !== source && index >= 0 && index < source.length && blanked[index] !== source[index]
}

export function matchAllOutsideBlanked(text, blanked, regex) {
  const out = []
  for (const m of text.matchAll(regex)) {
    if (!isStringBlankedAt(text, blanked, m.index)) out.push(m)
  }
  return out
}

export function execOutsideBlanked(text, blanked, regex) {
  const flags = regex.flags.includes("g") ? regex.flags : regex.flags + "g"
  const re = new RegExp(regex.source, flags)
  for (const m of text.matchAll(re)) {
    if (!isStringBlankedAt(text, blanked, m.index)) return m
  }
  return null
}

export function normalizeVisibleCopy(value) {
  return String(value).replace(/&nbsp;/gi, " ").replace(/\s+/g, " ").trim()
}

export function visibleCopySegments(text) {
  const cleaned = blankScriptStyleBlocks(text)
  const out = []
  for (const m of cleaned.matchAll(COPY_TEXT_RE)) {
    const copy = normalizeVisibleCopy(m[1] ?? "")
    if (copy === "") continue
    out.push({ copy, lower: copy.toLowerCase(), line: line_at_offset(cleaned, m.index + 1) })
  }
  return out
}

const CTA_EDGE_NOISE = new Set([..." \t\n\r\f\v.!…?→›»"])

export function trimCtaNoise(value) {
  let start = 0
  let end = value.length
  while (start < end && CTA_EDGE_NOISE.has(value[start])) start++
  while (end > start && CTA_EDGE_NOISE.has(value[end - 1])) end--
  return value.slice(start, end)
}

export function normalizeCtaText(inner) {
  const stripped = String(inner).replace(HTML_TAG_STRIP_RE, " ")
  return trimCtaNoise(normalizeVisibleCopy(stripped).toLowerCase())
}


export function iterElements(scanText, blankedText = scanText) {
  const out = []
  for (const m of scanText.matchAll(TAG_OPEN_RE)) {
    if (isStringBlankedAt(scanText, blankedText, m.index)) continue
    out.push({
      closing: m[1] === "/",
      tag: m[2].toLowerCase(),
      rawTag: m[2],
      attrs: m[3] ?? "",
      raw: m[0],
      index: m.index,
      end: m.index + m[0].length,
      selfClosing: /\/\s*>$/.test(m[0]),
    })
  }
  return out
}

export function classAttrValue(attrs) {
  const m = CLASS_ATTR_RE.exec(attrs)
  return m === null ? "" : (m[1] ?? m[2] ?? m[3] ?? "")
}

export function classTokens(attrs) {
  return classAttrValue(attrs).split(/\s+/).map((cls) => stripClassVariants(cls)).filter(Boolean)
}

export function hasSpread(attrs) {
  return /\{\s*\.\.\./.test(attrs)
}

export function roleAttrValue(attrs) {
  const m = ROLE_ATTR_RE.exec(attrs)
  return m === null ? "" : (m[1] ?? m[2] ?? "")
}

export function inputTypeValue(attrs) {
  const m = FORM_INPUT_TYPE_RE.exec(attrs)
  return (m === null ? "" : (m[1] ?? m[2] ?? "")).toLowerCase()
}

export function isCardish(attrs) {
  const cls = classAttrValue(attrs)
  if (cls === "" || CARD_EXCEPTION_RE.test(cls)) return false
  const tokens = classTokens(attrs)
  const rounded = tokens.some((c) => /^rounded(?:-|$)/.test(c))
  const surface = tokens.some((c) => /^(?:shadow(?:-|$)|border(?:-|$)|bg-[a-z]+-(?:50|100|200|700|800|900)\b|bg-white\b|bg-black\b|bg-card\b)/.test(c))
  return rounded && surface
}

export function isEyebrow(attrs) {
  const cls = classAttrValue(attrs)
  if (/\b(?:eyebrow|overline|kicker)\b/i.test(cls)) return true
  const tokens = classTokens(attrs)
  const small = tokens.some((c) => /^text-(?:xs|sm)$/.test(c))
  const upper = tokens.some((c) => /^uppercase$/.test(c))
  const tracked = tokens.some((c) => /^tracking-(?:wider|widest|\[[^\]]+\])/.test(c))
  return small && upper && tracked
}

export function isIconTile(attrs, following) {
  const tokens = classTokens(attrs)
  const rounded = tokens.some((c) => /^rounded(?:-|$)/.test(c))
  const tinted = tokens.some((c) => /^(?:bg|from)-[a-z]+-(?:[1-9]00)\b/.test(c))
  const boxed = tokens.some((c) => /^(?:size|w|h|p)-(?:\d|\[)/.test(c))
  if (!rounded || !tinted || !boxed) return false
  return /^\s*(?:<svg\b|<[A-Z][A-Za-z0-9]*Icon\b|[\u{1F300}-\u{1FAFF}])/u.test(following)
}

export function isItalicSerif(attrs) {
  const tokens = classTokens(attrs)
  return tokens.includes("italic") && tokens.some((c) => /^font-serif\b/.test(c))
}

export function isNegativeDisplayTracking(attrs) {
  const tokens = classTokens(attrs)
  const display = tokens.some((c) => /^text-(?:[4-9]xl|\[(?:[3-9]\d|1\d\d)(?:\.\d+)?px\])/.test(c))
  const tight = tokens.some((c) => /^tracking-(?:tight|tighter|\[?-)/.test(c))
  return display && tight
}

export function isOversizedHeadingClass(attrs) {
  const tokens = classTokens(attrs)
  return tokens.some((c) => /^text-(?:8xl|9xl|\[(?:8[8-9]|9\d|1\d\d)(?:\.\d+)?px\])/.test(c))
}

export function line_index_at(text, offset) {
  return line_at_offset(text, Math.max(0, Math.min(text.length, offset)))
}
