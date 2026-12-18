import { readAuxText } from "../../ops/file-state/aux-text.mjs"
import { parseUnambiguousJson } from "../../gate/json.mjs"
import { join } from "node:path"

export const THEME_CANDIDATES = [
  "DESIGN.md",
  "docs/DESIGN.md",
  "design.json",
  "tokens.json",
  "tokens.css",
  "styles/tokens.css",
  "tailwind.config.ts",
  "tailwind.config.js",
  "tailwind.config.mjs",
  "tailwind.config.cjs",
  "src/styles/tokens.css",
  "src/index.css",
  "src/app/globals.css",
  "app/globals.css",
]

export const CSS_VAR_DEF_RE = /(--[A-Za-z0-9_-]+)\s*:\s*([^;}\n]+);/g

export function extractCssVarsFromText(text, targetMap = new Map()) {
  for (const m of text.matchAll(CSS_VAR_DEF_RE)) {
    const name = m[1].trim()
    const val = m[2].trim()
    if (name !== "" && val !== "") targetMap.set(name, val)
  }
  return targetMap
}

// Waiver vocabulary consumed by ui/* rules; mirrored in crates/slop-ui via gen-ui-patterns.
export const WAIVER_TOKENS = ["purple", "indigo", "violet", "gradient-text", "dark-glow", "bounce", "nested-card", "eyebrow", "kicker", "icon-tile", "serif-accent", "oversized-h1", "negative-tracking", "numbered-section"]

// CSS Color 4 named colors; mirrored in crates/slop-ui via gen-ui-patterns.
export const NAMED_COLORS = [
  "aliceblue", "antiquewhite", "aqua", "aquamarine", "azure", "beige", "bisque", "black",
  "blanchedalmond", "blue", "blueviolet", "brown", "burlywood", "cadetblue", "chartreuse",
  "chocolate", "coral", "cornflowerblue", "cornsilk", "crimson", "cyan", "darkblue",
  "darkcyan", "darkgoldenrod", "darkgray", "darkgreen", "darkgrey", "darkkhaki",
  "darkmagenta", "darkolivegreen", "darkorange", "darkorchid", "darkred", "darksalmon",
  "darkseagreen", "darkslateblue", "darkslategray", "darkslategrey", "darkturquoise",
  "darkviolet", "deeppink", "deepskyblue", "dimgray", "dimgrey", "dodgerblue", "firebrick",
  "floralwhite", "forestgreen", "fuchsia", "gainsboro", "ghostwhite", "gold", "goldenrod",
  "gray", "green", "greenyellow", "grey", "honeydew", "hotpink", "indianred", "indigo",
  "ivory", "khaki", "lavender", "lavenderblush", "lawngreen", "lemonchiffon", "lightblue",
  "lightcoral", "lightcyan", "lightgoldenrodyellow", "lightgray", "lightgreen", "lightgrey",
  "lightpink", "lightsalmon", "lightseagreen", "lightskyblue", "lightslategray",
  "lightslategrey", "lightsteelblue", "lightyellow", "lime", "limegreen", "linen",
  "magenta", "maroon", "mediumaquamarine", "mediumblue", "mediumorchid", "mediumpurple",
  "mediumseagreen", "mediumslateblue", "mediumspringgreen", "mediumturquoise",
  "mediumvioletred", "midnightblue", "mintcream", "mistyrose", "moccasin", "navajowhite",
  "navy", "oldlace", "olive", "olivedrab", "orange", "orangered", "orchid", "palegoldenrod",
  "palegreen", "paleturquoise", "palevioletred", "papayawhip", "peachpuff", "peru", "pink",
  "plum", "powderblue", "purple", "rebeccapurple", "red", "rosybrown", "royalblue",
  "saddlebrown", "salmon", "sandybrown", "seagreen", "seashell", "sienna", "silver",
  "skyblue", "slateblue", "slategray", "slategrey", "snow", "springgreen", "steelblue",
  "tan", "teal", "thistle", "tomato", "transparent", "turquoise", "violet", "wheat",
  "white", "whitesmoke", "yellow", "yellowgreen", "currentcolor",
]

const NAMED_COLOR_SET = new Set(NAMED_COLORS)
const WAIVER_SET = new Set(WAIVER_TOKENS)
const VOCAB_SET = new Set([...NAMED_COLORS, ...WAIVER_TOKENS])

export const TAILWIND_SECTIONS = [
  "colors", "fontSize", "fontFamily", "fontWeight", "lineHeight", "letterSpacing",
  "spacing", "borderRadius", "maxWidth", "minWidth", "height", "width", "zIndex",
  "opacity", "boxShadow", "dropShadow", "transitionDuration", "transitionTimingFunction",
]

export const TAILWIND_SECTION_TYPES = {
  colors: "color",
  fontSize: "fontSize",
  fontFamily: "fontFamily",
  fontWeight: "fontWeight",
  lineHeight: "lineHeight",
  letterSpacing: "letterSpacing",
  spacing: "dimension",
  borderRadius: "dimension",
  maxWidth: "dimension",
  minWidth: "dimension",
  height: "dimension",
  width: "dimension",
  zIndex: "number",
  opacity: "number",
  boxShadow: "shadow",
  dropShadow: "shadow",
  transitionDuration: "duration",
  transitionTimingFunction: "easing",
}

const HEX_COLOR_RE = /#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\b/gi
const COLOR_FN_RE = /\b(?:rgba?|hsla?)\([^)]*\)/gi
const ANY_COLOR_RE = /#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\b|\b(?:rgba?|hsla?)\([^)]*\)/i
const WORD_RE = /[A-Za-z]+/g

function namedColorsIn(text) {
  const found = []
  for (const m of String(text).matchAll(WORD_RE)) {
    const w = m[0].toLowerCase()
    if (NAMED_COLOR_SET.has(w)) found.push(w)
  }
  return found
}

function colorLiteralsIn(text) {
  const out = []
  for (const m of String(text).matchAll(HEX_COLOR_RE)) out.push(m[0].toLowerCase())
  HEX_COLOR_RE.lastIndex = 0
  for (const m of String(text).matchAll(COLOR_FN_RE)) out.push(m[0].toLowerCase().replace(/\s+/g, " "))
  COLOR_FN_RE.lastIndex = 0
  return out
}

const WAIVER_WORD_RE = /\b(?:purple|indigo|violet|gradient-text|dark-glow|bounce|nested-card|eyebrow|kicker|icon-tile|serif-accent|oversized-h1|negative-tracking|numbered-section)\b/i

function hasColorSignal(text) {
  return ANY_COLOR_RE.test(text) || WAIVER_WORD_RE.test(text) || namedColorsIn(text).length > 0
}

function inferTokenType(key, value, group) {
  const kv = `${key} ${group ?? ""}`.toLowerCase()
  if (ANY_COLOR_RE.test(value) || namedColorsIn(value).length > 0 || /colou?r/.test(kv)) return "color"
  if (/font|typeface|family/.test(kv) || /^["']/.test(value.trim())) return "font"
  if (/spacing|space|gap|pad|margin|radius|rounded|size|scale|width|height|dimension/.test(kv)) return "dimension"
  if (/^(?:[-+]?\d+(?:\.\d+)?)(?:px|rem|em|%|vh|vw|svh|lvh|dvh|ms|s)?$/.test(value.trim())) return "dimension"
  return null
}

// DESIGN.md: only declaration-shaped lines may mint tokens or waivers; negated prose never does.

const MD_HEADING_RE = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/
const MD_FENCE_RE = /^\s*(```|~~~)/
const MD_BULLET_RE = /^\s*(?:[-*+]|\d{1,3}[.)])\s+(.+?)\s*$/
const MD_KEYVAL_RE = /^\s*["'`]{0,2}(--?[A-Za-z_][\w.-]*|[A-Za-z_][\w.-]*)["'`]?\s*[:=]\s*(.+?)\s*$/
const MD_PROP_RE = /(--?[A-Za-z_][\w.-]*|[A-Za-z_][\w-]*)\s*:\s*([^;{}()\n]+)/g
const MD_ALLOW_RE = /^(?:allow|allowed|permit|permitted|approved?|whitelist)\b\s*[:：=]?\s*(.+)$/i
const MD_DENY_RE = /^(?:deny|denied|forbid|forbidden|ban|banned|disallow|disallowed|blocklist|blacklist|do\s+not\s+use|don't\s+use|does\s+not\s+use|never\s+use|must\s+not\s+use|should\s+not\s+use|avoid|no)\b\s*[:：=]?\s*(.*)$/i
const MD_NEGATION_RE = /\b(?:do\s+not|don't|does\s+not|doesn't|did\s+not|didn't|never|must\s+not|mustn't|should\s+not|shouldn't|shall\s+not|cannot|can't|can\s+not|won't|would\s+not|avoid|refrain\s+from|steer\s+clear\s+of|forbidden|forbids|banned|denied|disallowed|prohibited|instead\s+of|rather\s+than|without|except|but\s+not|isn't|aren't|wasn't|weren't|not)\b/i
const ATOM_STRIP_RE = /^[`*_'"().,\[\]#]+|[`*_'"().,\[\]#]+$/g

function cleanAtom(s) {
  return String(s).replace(ATOM_STRIP_RE, "")
}

function slugifyGroup(heading) {
  return String(heading).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || null
}

function directiveNames(text) {
  const names = []
  for (const part of String(text).split(/[\s,;|]+/)) {
    const a = cleanAtom(part).toLowerCase()
    if (a !== "") names.push(a)
  }
  for (const lit of colorLiteralsIn(text)) names.push(lit)
  return names
}

// Prose-like values ("purple is nice") yield no waiver atoms.
function valueWaiverAtoms(value) {
  const atoms = String(value).split(/[\s,;|]+/).map(cleanAtom).filter((a) => a !== "")
  const hasSignal =
    ANY_COLOR_RE.test(value) ||
    /var\(--|--[A-Za-z]/.test(value) ||
    /[\d.]+(?:px|rem|em|%|vh|vw|svh|lvh|dvh|ms|s)\b/.test(value) ||
    /["'`]/.test(value)
  if (atoms.length > 2 && !hasSignal) return []
  return atoms.filter((a) => VOCAB_SET.has(a.toLowerCase())).map((a) => a.toLowerCase())
}

function designMdDecls(line, fenced, wasBullet) {
  const s = line.trim()
  if (s === "") return []
  if (fenced) {
    const kv = MD_KEYVAL_RE.exec(s)
    if (kv !== null && !/^\//.test(kv[2].trim())) {
      return [{ key: kv[1].replace(/^[`'"]+|[`'"]+$/g, ""), value: kv[2].trim() }]
    }
    const out = []
    for (const m of s.matchAll(MD_PROP_RE)) {
      const v = m[2].trim()
      if (v !== "" && !/^[[({/]/.test(v)) out.push({ key: m[1], value: v })
    }
    return out
  }
  if (s.startsWith("|")) {
    const cells = s.split("|").map((c) => c.trim()).filter((c) => c !== "")
    if (cells.length >= 2) return [{ key: cells[0], value: cells.slice(1).join(" ") }]
    return []
  }
  const kv = MD_KEYVAL_RE.exec(s)
  if (kv !== null && !/^\//.test(kv[2].trim())) {
    return [{ key: kv[1].replace(/^[`'"]+|[`'"]+$/g, ""), value: kv[2].trim() }]
  }
  if (wasBullet && hasColorSignal(s)) {
    const atoms = s.split(/\s+/)
    let key = atoms[0] ?? s
    for (const a of atoms) {
      const c = cleanAtom(a)
      if (/^[A-Za-z_][\w.-]*$/.test(c) || ANY_COLOR_RE.test(c) || NAMED_COLOR_SET.has(c.toLowerCase())) {
        key = c === "" ? a : c
        break
      }
    }
    return [{ key, value: s }]
  }
  return []
}

function addToken(tokens, name, entry) {
  if (name === "") return
  tokens.set(name, entry)
}

function parseDesignMd(raw, rel, tokens, cssVars, allowTokens) {
  let group = null
  let inFence = false
  for (const rawLine of String(raw).split("\n")) {
    const line = rawLine.replace(/\r$/, "")
    if (MD_FENCE_RE.test(line)) {
      inFence = !inFence
      continue
    }
    const head = MD_HEADING_RE.exec(line)
    if (head !== null && !inFence) {
      group = slugifyGroup(head[1])
      continue
    }
    const trimmed = line.trim()
    if (trimmed === "") continue
    const bullet = MD_BULLET_RE.exec(line)
    const body = bullet !== null ? bullet[1].trim() : trimmed

    const allow = MD_ALLOW_RE.exec(body)
    if (allow !== null) {
      for (const n of directiveNames(allow[1])) allowTokens.add(n)
      continue
    }
    const deny = MD_DENY_RE.exec(body)
    if (deny !== null) {
      for (const n of directiveNames(deny[1] ?? "")) allowTokens.delete(n)
      continue
    }
    if (MD_NEGATION_RE.test(body)) {
      for (const w of body.matchAll(WORD_RE)) {
        const lw = w[0].toLowerCase()
        if (VOCAB_SET.has(lw)) allowTokens.delete(lw)
      }
      for (const lit of colorLiteralsIn(body)) allowTokens.delete(lit)
      continue
    }
    for (const decl of designMdDecls(body, inFence, bullet !== null)) {
      const name = cleanAtom(decl.key).toLowerCase().replace(/\s+/g, "-")
      if (name === "") continue
      const value = decl.value.replace(/\s+/g, " ").replace(/;+\s*$/, "").trim().slice(0, 300)
      addToken(tokens, name, {
        value,
        type: inferTokenType(decl.key, value, group),
        group,
        source: rel,
        kind: "design-md",
      })
      if (VOCAB_SET.has(name) || WAIVER_SET.has(name)) allowTokens.add(name)
      for (const seg of name.split(/[-_.\s]+/)) {
        const ls = seg.toLowerCase()
        if (VOCAB_SET.has(ls)) allowTokens.add(ls)
      }
      for (const a of valueWaiverAtoms(value)) allowTokens.add(a)
      for (const lit of colorLiteralsIn(value)) allowTokens.add(lit)
      if (name.startsWith("--")) cssVars.set(name, value)
    }
  }
}

// JSON / DTCG tokens

function collectJsonRaw(node, path, typeCtx, dtcg, out) {
  if (node === null || node === undefined) return
  if (typeof node !== "object") {
    if (path.length > 0 && (typeof node === "string" || typeof node === "number" || typeof node === "boolean")) {
      out.push({ path, value: node, type: typeCtx, dtcg })
    }
    return
  }
  const isArr = Array.isArray(node)
  const keys = isArr ? node.map((_, i) => String(i)) : Object.keys(node)
  const nodeDtcg = dtcg || keys.some((k) => k.startsWith("$"))
  const ownType = !isArr && typeof node.$type === "string" ? node.$type : typeCtx
  if (!isArr && Object.prototype.hasOwnProperty.call(node, "$value")) {
    out.push({ path, value: node.$value, type: ownType, dtcg: nodeDtcg })
    return
  }
  for (const k of keys) {
    if (k.startsWith("$")) continue
    collectJsonRaw(node[k], [...path, k], ownType, nodeDtcg, out)
  }
}

const ALIAS_RE = /^\{[^{}]+\}$/

function parseJsonTokens(parsed, rel, tokens, cssVars, allowTokens) {
  const raw = []
  collectJsonRaw(parsed, [], null, false, raw)
  const byPath = new Map(raw.filter((e) => e.path.length > 0).map((e) => [e.path.join("."), e]))
  for (const e of raw) {
    if (e.path.length === 0) continue
    let value = e.value
    let aliasType = null
    if (typeof value === "string" && ALIAS_RE.test(value)) {
      const seen = new Set()
      for (let depth = 0; depth < 8 && typeof value === "string" && ALIAS_RE.test(value); depth++) {
        const key = value.slice(1, -1)
        if (seen.has(key)) break
        seen.add(key)
        const target = byPath.get(key)
        if (target === undefined) break
        value = target.value
        aliasType = target.type
      }
    }
    const name = e.path.join(".")
    const group = e.path.length > 1 ? e.path.slice(0, -1).join(".") : null
    const strVal = typeof value === "string" ? value : value === undefined ? "" : JSON.stringify(value)
    addToken(tokens, name, { value: strVal, type: e.type ?? aliasType ?? null, group, source: rel, kind: e.dtcg ? "dtcg" : "json" })
    if (typeof value === "string" && value !== "") cssVars.set(`--${e.path.join("-")}`, value)
    for (const seg of name.split(/[.\-_\s]+/)) {
      const ls = seg.toLowerCase()
      if (VOCAB_SET.has(ls)) allowTokens.add(ls)
    }
  }
}

// Tailwind config: conservative JS object scan, never evals.

function jsSkipWsComments(text, i) {
  for (;;) {
    while (i < text.length && /\s/.test(text[i])) i++
    if (text[i] === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i + 2)
      i = nl < 0 ? text.length : nl + 1
      continue
    }
    if (text[i] === "/" && text[i + 1] === "*") {
      const e = text.indexOf("*/", i + 2)
      i = e < 0 ? text.length : e + 2
      continue
    }
    return i
  }
}

function jsSkipString(text, i) {
  const quote = text[i]
  i++
  while (i < text.length) {
    if (text[i] === "\\") i += 2
    else if (text[i] === quote) return i + 1
    else i++
  }
  return i
}

function jsObjectSpan(text, open) {
  let i = open + 1
  let depth = 1
  while (i < text.length && depth > 0) {
    const c = text[i]
    if (c === '"' || c === "'" || c === "`") {
      i = jsSkipString(text, i)
      continue
    }
    if (c === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i + 2)
      i = nl < 0 ? text.length : nl + 1
      continue
    }
    if (c === "/" && text[i + 1] === "*") {
      const e = text.indexOf("*/", i + 2)
      i = e < 0 ? text.length : e + 2
      continue
    }
    if (c === "{") depth++
    else if (c === "}") depth--
    i++
  }
  return depth === 0 ? { start: open + 1, end: i - 1 } : { start: open + 1, end: text.length }
}

const JS_KEY_RE = /["'`]?([A-Za-z0-9_.-]+)["'`]?\s*:/y

function jsValueEnd(text, i, limit) {
  let depth = 0
  while (i < limit) {
    const c = text[i]
    if (c === '"' || c === "'" || c === "`") {
      i = jsSkipString(text, i)
      continue
    }
    if (c === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i + 2)
      i = nl < 0 ? limit : Math.min(nl + 1, limit)
      continue
    }
    if (c === "/" && text[i + 1] === "*") {
      const e = text.indexOf("*/", i + 2)
      i = e < 0 ? limit : Math.min(e + 2, limit)
      continue
    }
    if (c === "{" || c === "[" || c === "(") depth++
    else if (c === "}" || c === "]" || c === ")") {
      if (depth === 0) return { end: i, closed: c === "}" }
      depth--
    } else if (c === "," && depth === 0) return { end: i, closed: false }
    i++
  }
  return { end: limit, closed: false }
}

function unwrapJsString(v) {
  const t = v.trim()
  if (t.length >= 2) {
    const q = t[0]
    if ((q === '"' || q === "'" || q === "`") && t[t.length - 1] === q) return t.slice(1, -1)
  }
  return t
}

function collectTailwindTokens(text, openBrace, prefix, depth, out) {
  const span = jsObjectSpan(text, openBrace)
  const sectionSet = new Set(TAILWIND_SECTIONS)
  let i = jsSkipWsComments(text, span.start)
  while (i < span.end) {
    i = jsSkipWsComments(text, i)
    if (i >= span.end) break
    JS_KEY_RE.lastIndex = i
    const km = JS_KEY_RE.exec(text)
    if (km === null) break
    const key = km[1]
    let v = jsSkipWsComments(text, i + km[0].length)
    if (v >= span.end) break
    const isObj = text[v] === "{"
    const vend = isObj ? Math.min(jsObjectSpan(text, v).end + 1, text.length) : jsValueEnd(text, v, span.end).end
    const rawVal = text.slice(v, vend).trim()
    if (isObj) {
      const allowed = depth > 0 || sectionSet.has(key)
      if (allowed && depth < 3) collectTailwindTokens(text, v, [...prefix, key], depth + 1, out)
    } else if (depth > 0) {
      const name = [...prefix, key].join(".")
      const section = prefix[0] === "tailwind" ? prefix[1] : prefix[prefix.length - 1]
      const value = unwrapJsString(rawVal).slice(0, 300)
      if (value !== "") {
        out.push({
          name,
          value,
          type: TAILWIND_SECTION_TYPES[section] ?? null,
          group: prefix.join("."),
          kind: "tailwind",
        })
      }
    }
    i = jsSkipWsComments(text, vend)
    if (text[i] === ",") i++
  }
}

function parseTailwindConfig(raw, rel, tokens, allowTokens) {
  const re = /\bextend\s*[:=]\s*\{/g
  for (const m of String(raw).matchAll(re)) {
    const before = String(raw).slice(Math.max(0, m.index - 400), m.index)
    if (!/\btheme\b/.test(before)) continue
    const open = m.index + m[0].length - 1
    const found = []
    collectTailwindTokens(raw, open, ["tailwind"], 0, found)
    for (const t of found) {
      addToken(tokens, t.name, { value: t.value, type: t.type, group: t.group, source: rel, kind: "tailwind" })
      for (const seg of t.name.split(/[.\-_\s]+/)) {
        const ls = seg.toLowerCase()
        if (VOCAB_SET.has(ls)) allowTokens.add(ls)
      }
    }
  }
}

export function loadProjectDesignContext(root, uiAllowTokens = []) {
  const cssVars = new Map()
  const allowTokens = new Set(uiAllowTokens.map((t) => String(t).toLowerCase()))
  const sources = []
  const tokens = new Map()
  const problems = []
  let designMd = null

  if (root) {
    for (const rel of THEME_CANDIDATES) {
      const abs = join(root, rel)
      // integrity failures (oversize, bad UTF-8, links) fail closed like other aux inputs; only absent files skip
      const input = readAuxText(abs, `design token ${rel}`)
      if (input === null) continue
      const raw = input.text
      sources.push(rel)
      try {
        if (rel.endsWith("DESIGN.md")) {
          designMd = rel
          parseDesignMd(raw, rel, tokens, cssVars, allowTokens)
        } else if (rel.endsWith(".css")) {
          extractCssVarsFromText(raw, cssVars)
          const local = new Map()
          extractCssVarsFromText(raw, local)
          for (const [name, value] of local) {
            addToken(tokens, name, { value, type: null, group: null, source: rel, kind: "css-var" })
          }
        } else if (rel.endsWith(".json")) {
          try {
            const parsed = parseUnambiguousJson(raw)
            parseJsonTokens(parsed, rel, tokens, cssVars, allowTokens)
          } catch (error) {
            // An existing but unparseable token file mints an empty token universe, which false-positives ui findings.
            problems.push({ rel, detail: error instanceof Error ? error.message : String(error) })
          }
        } else if (/tailwind\.config\.(?:[cm]?[jt]s)$/.test(rel)) {
          parseTailwindConfig(raw, rel, tokens, allowTokens)
        }
      } catch {
        // a malformed theme file must never break the scan
      }
    }
  }

  return { cssVars, allowTokens, sources, designMd, tokens, problems }
}

export function buildProjectFixHint(ruleId, projectCtx, fallback) {
  if (!projectCtx) return fallback
  const colorVars = [...projectCtx.cssVars.keys()].filter((k) => /(?:color|text|fg|bg|surface|accent|brand)/i.test(k)).slice(0, 3)
  const radiusVars = [...projectCtx.cssVars.keys()].filter((k) => /radius/i.test(k)).slice(0, 2)
  const srcHint = projectCtx.sources[0] ? ` (${projectCtx.sources[0]})` : ""
  if (ruleId === "ui/wcag-contrast" && colorVars.length > 0) {
    return `replace low-contrast pair with project tokens ${colorVars.join(", ")}${srcHint} to meet WCAG AA`
  }
  if (ruleId === "ui/ai-visual-tells") {
    const vars = [...colorVars, ...radiusVars].slice(0, 3)
    if (vars.length > 0) return `use project design tokens ${vars.join(", ")}${srcHint} instead of generic AI styling`
    if (projectCtx.designMd) return `follow palette & typography defined in ${projectCtx.designMd}`
  }
  if (ruleId === "ui/token-broken-ref") {
    return `define the custom property in the theme or fix the var() name${srcHint}`
  }
  if (ruleId.startsWith("ui/token-")) {
    const names = [...(projectCtx.tokens instanceof Map ? projectCtx.tokens.keys() : [])].slice(0, 3)
    return names.length > 0
      ? `replace the raw value with a declared token (${names.join(", ")})${srcHint}`
      : `replace the raw value with a token declared in the project theme${srcHint}`
  }
  return fallback
}
