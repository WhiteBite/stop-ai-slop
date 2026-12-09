import { parseAllowTokens as parseAllowTokensShared } from "../shared/allow.mjs"
import { collectMatchingFiles, toRel } from "../../runtime/paths.mjs"
import { CLI_SKIPPED_SEGMENTS } from "../../profiles.mjs"
import { readScannable } from "../../runtime/diskio.mjs"
import { isGeneratedFile } from "../../generated.mjs"
import { contrastRatio, parseColor } from "./wcag.mjs"
import { buildProjectFixHint, extractCssVarsFromText, loadProjectDesignContext } from "./tokens.mjs"

export const UI_EXT_RE = /\.(?:html|htm|css|scss|jsx|tsx|vue|svelte|astro|svg)$/i

export const ALLOW_DIRECTIVE_RE = /(?:data-slop-allow=["']([^"']+)["']|--slop-allow\s*:\s*([^;}\n]+)|slop-allow\s*:\s*([^*\n]+)|stop-ai-slop-ignore-(?:line|next-line|file)(?:\s+([a-z0-9_/, -]+))?)/i
export const REFLEX_OVERRIDE_RE = /reflex-override\s*:\s*([a-z0-9_/,-]+(?:\s*,\s*[a-z0-9_/,-]+)*)\s+(?:—|--|-|:)\s*(\S.+?)(?:\*\/|$)/i

export const PLACEHOLDER_RE = /\blorem\s+ipsum\b|picsum\.photos|pravatar\.cc|via\.placeholder|placehold\.co\b|placehold\.it\b|\bdummyimage\b|<img\b[^>]*\bsrc\s*=\s*["']\s*["']/i
export const PLACEHOLDER_NAME_RE = /\b(?:John|Jane)\s+Doe\b/i
export const TODO_WORD_RE = /\b(?:TODO|FIXME)\b/
export const TODO_LINE_COMMENT_RE = /\/\//
export const TODO_TEXT_RE = />[^<>\n]*\b(?:TODO|FIXME)\b[^<>\n]*</
export const LINE_TODO_RE = /^\s*(?:TODO|FIXME)\b/
export const HTML_DOC_RE = /<html\b/i
export const HTML_TAG_FULL_RE = /<html\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi
export const META_TAG_RE = /<meta\b[^>]*>/gi
export const META_NAME_ATTR_RE = /(?:^|\s)name\s*=\s*["']?([A-Za-z-]+)["']?/i
export const META_CONTENT_ATTR_RE = /(?:^|\s)content\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i
export const VP_USER_SCALABLE_RE = /(?:^|[;,])\s*user-scalable\s*=\s*no\b/i
export const VP_MAX_SCALE_RE = /(?:^|[;,])\s*maximum-scale\s*=\s*([0-9]+(?:\.[0-9]+)?)/i
export const DEAD_LINK_RE = /<(?:a|button|area)\b[^>]*\bhref\s*=\s*\{?["'](?:\s*|#|javascript\s*:\s*void\s*\(\s*0*\s*\)\s*)["']\}?/gi
export const HREF_VALUE_RE = /\bhref\s*=\s*\{?["']([\s\S]*?)["']\}?/i
export const INPUT_TAG_RE = /<input\b[^>]*>/gi
export const INPUT_PLACEHOLDER_RE = /(?:^|\s)placeholder\s*=/i
export const INPUT_NAME_RE = /(?:^|\s)(?:aria-label|aria-labelledby|title)\s*=/i
export const INPUT_ID_RE = /(?:^|\s)id\s*=\s*(?:["']([^"']+)["']|\{\s*["']([^"']+)["']\s*\})/i
export const INPUT_TYPE_HIDDEN_RE = /(?:^|\s)type\s*=\s*["']hidden["']/i
export const LABEL_TAG_RE = /<label\b[^>]*>/gi
export const LABEL_FOR_RE = /\b(?:for|htmlFor)\s*=\s*(?:["']([^"']+)["']|\{\s*["']([^"']+)["']\s*\})/i
export const MOTION_ALL_RE = /\b(?:transition(?:-property)?|will-change)\s*:\s*all\b/i
export const MOTION_LAYOUT_RE = /\btransition(?:-property)?\s*:[^;}\n]*\b(?:width|height|top|left|right|bottom|margin|padding)\b/i

export const GRADIENT_TEXT_RE = /(?:bg-clip-text[^"'\n]*text-transparent|text-transparent[^"'\n]*bg-clip-text|-webkit-background-clip\s*:\s*text)/i
export const PURPLE_WASH_RE = /\b(?:from-(?:purple|indigo|violet)-[4-7]00[^"'\n]*to-(?:indigo|purple|fuchsia|pink)-[4-7]00|linear-gradient\([^)]*(?:#(?:6366f1|8b5cf6|a855f7|7c3aed|4f46e5)|purple|indigo)[^)]*(?:#(?:6366f1|8b5cf6|a855f7|7c3aed|4f46e5|ec4899)|indigo|violet|fuchsia))/i
export const CARD_STRIPE_RE = /\bborder-l-[248]\b[^"'\n]*\brounded\b|\brounded\b[^"'\n]*\bborder-l-[248]\b/
export const BOUNCE_BEZIER_RE = /cubic-bezier\(\s*[\d.]+\s*,\s*(?:-0\.\d+|1\.[2-9]\d*)\s*,/
export const NEON_GLOW_RE = /box-shadow\s*:[^;}\n]*\b0(?:px)?\s+0(?:px)?\s+(?:[3-9]\d|\d{3,})px\b/i
export const BIG_RADIUS_RE = /border-radius\s*:\s*([4-9]\d|\d{3,})px\b/i
export const EMOJI_ICON_RE = /<(?:span|i|div)\b[^>]*class=["'][^"']*icon[^"']*["'][^>]*>\s*[\u{1F300}-\u{1FAFF}]/u

export const COPY_OOPS_RE = />\s*Oops!\s*(?:Something went wrong)?/i
export const COPY_LIVE_CLOCK_RE = /\bLIVE\s+09:41\b/
export const COPY_BENEFIT_RE = /\b(?:supercharge\s+your\s+workflow|unlock\s+the\s+power\s+of|revolutionize\s+your|seamless\s+experience|elevate\s+your\s+(?:productivity|workflow|experience))\b/i
export const COPY_FAKE_STAT_RE = /\b(?:99\.9%|10x\s+(?:faster|better)|10,000\+\s+(?:users|teams|customers))\b/i

export const SCRIPT_STYLE_BLOCK_RE = /<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)>/gi
export const COPY_TEXT_RE = />([^<>]+)</g
export const CTA_ELEMENT_RE = /<(?:a|button)\b[^>]*>([\s\S]{0,240}?)<\/(?:a|button)>/gi
export const HTML_TAG_STRIP_RE = /<[^>]+>/g
export const VAGUE_CTA_WORDS = new Set([
  "learn more",
  "read more",
  "see more",
  "get started",
  "click here",
  "try now",
  "start now",
  "подробнее",
  "узнать больше",
  "читать далее",
  "нажмите сюда",
  "приступить",
])
export const STOCK_IMAGE_RE = /\b((?:images\.unsplash\.com|source\.unsplash\.com|images\.pexels\.com|cdn\.pixabay\.com|unsplash\.com\/photos|(?:www\.)?pexels\.com\/(?:photo|video)|(?:www\.)?pixabay\.com\/(?:photos|images)))(?:[/?#]|\s|["')>]|$)/i
export const HEADING_ELEMENT_RE = /<h[1-6]\b[^>]*>([\s\S]{0,240}?)<\/h[1-6]>/gi
export const HEADING_EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u
export const FILLER_COPY_RE = /(?:\b(?:just|simply|easily)\s+(?:click|tap|press|add|enter|paste|install|run|drop|drag|configure|set up|integrate|connect|upload|choose|select|sign up)\b|\b(?:amazing|seamless(?:ly)?|effortless(?:ly)?|magical(?:ly)?)\b|(?:^|\s)(?:просто|легко)\s+(?:нажмите|кликните|введите|добавьте|установите|запустите|подключите|выберите)(?:\s|$|[,.!?])|(?:^|\s)(?:потрясающ[а-яё]*|бесшовн[а-яё]*|волшебн[а-яё]*)(?:\s|$|[,.!?]))/u
export const TESTIMONIAL_TEMPLATE_RE = /(?:\b(?:this product changed my life|this tool changed my life|it's a game changer|it is a game changer|best tool i've ever used|best tool i have ever used|i can't imagine working without it)\b|(?:^|\s)(?:этот продукт изменил мою жизнь|этот инструмент изменил мою жизнь|лучший инструмент, который я использовал|не могу представить работу без него)(?:\s|$|[,.!?]))/u

export const PROP_BOOL_NAME_RE = /\b(?:is|has|show|hide|can|with|no|enable|disable)[A-Z][A-Za-z0-9]*/g

export const TOKEN_VAR_REF_RE = /var\(\s*(--[A-Za-z0-9_-]+)\s*\)/g
export const TOKEN_VAR_USE_RE = /var\(\s*--/g
export const TOKEN_HEX_RE = /#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\b/gi
export const TOKEN_COLORFN_RE = /\b(?:rgba?|hsla?)\([^)\n]*\)/gi
export const TOKEN_PX_RE = /(-?\d+(?:\.\d+)?)(px|rem)\b/gi
export const TOKEN_CLASS_RE = /\bclass(?:Name)?\s*=\s*(?:"([^"\n]*)"|'([^'\n]*)'|`([^`\n]*)`|\{((?:[^{}]|\{[^{}]*\}){0,800})\})/g
export const TOKEN_QUOTED_RE = /"([^"\n]*)"|'([^'\n]*)'|`([^`\n]*)`/g
export const TOKEN_ARBITRARY_RE = /^([A-Za-z][A-Za-z0-9-]*)-\[([^\]\n]{1,160})\]$/
export const TOKEN_ARB_DIM_RE = /^(-?\d+(?:\.\d+)?)(px|rem)$/
export const TOKEN_SCALE_PROP_RE = /^(?:padding(?:-[a-z]+)?|margin(?:-[a-z]+)?|gap|row-gap|column-gap|inset(?:-[a-z]+)?|top|right|bottom|left|border(?:-[a-z]+)*-radius)$/
export const TOKEN_DIM_PROP_RE = /^(?:padding(?:-[a-z]+)?|margin(?:-[a-z]+)?|gap|row-gap|column-gap|inset(?:-[a-z]+)?|top|right|bottom|left|width|height|min-width|min-height|max-width|max-height|font-size|line-height|letter-spacing|border(?:-[a-z]+)*-radius|border(?:-(?:top|right|bottom|left|block|inline|x|y|start|end))?(?:-width)?|outline(?:-width|-offset)?|scroll-margin(?:-[a-z]+)?|scroll-padding(?:-[a-z]+)?|text-indent|column-width|flex-basis|grid-template-columns|grid-template-rows|background-position|background-size)$/
export const TOKEN_SCALE_UTIL_RE = /^(?:p|px|py|pt|pb|pl|pr|ps|pe|m|mx|my|mt|mb|ml|mr|ms|me|gap|gap-x|gap-y|space-x|space-y|inset|inset-x|inset-y|top|right|bottom|left|start|end)$/
export const TOKEN_DIM_UTIL_RE = /^(?:p|px|py|pt|pb|pl|pr|ps|pe|m|mx|my|mt|mb|ml|mr|ms|me|gap|gap-x|gap-y|space-x|space-y|inset|inset-x|inset-y|top|right|bottom|left|start|end|w|h|min-w|min-h|max-w|max-h|size|basis|indent|border|border-[xy]|border-[trbl]|outline|text)$/
export const TOKEN_COLOR_UTIL_RE = /^(?:bg|text|border|border-[xytrbl]|from|via|to|ring|ring-offset|fill|stroke|caret|accent|divide|placeholder|decoration|outline|shadow|inset-ring)$/
export const TOKEN_RADIUS_UTIL_RE = /^rounded(?:-[a-z]{1,2})?$/
export const TOKEN_CSS_COMMENT_RE = /\/\*[\s\S]*?\*\//g
export const TOKEN_URL_STRIP_RE = /url\([^)]*\)|data:[^;\s)"']*|"[^"\n]*"|'[^'\n]*'/gi
export const TOKEN_JS_COMMENT_RE = /(?:^|[^:"'`\w])\/\//
export const TOKEN_CAMEL_PROP_RE = /([a-z0-9])([A-Z])/g
export const TOKEN_STYLE_ATTR_RE = /\bstyle\s*=\s*"([^"]*)"|\bstyle\s*=\s*'([^']*)'/g
export const TOKEN_STYLE_OBJ_RE = /\bstyle\s*=\s*\{\{([\s\S]*?)\}\}/g
export const TOKEN_STYLE_PAIR_RE = /([A-Za-z_$][\w$]*)\s*:\s*(?:"([^"\n]*)"|'([^'\n]*)'|`([^`\n]*)`|(-?\d+(?:\.\d+)?))/g

export function isUiFile(rel) {
  return UI_EXT_RE.test(String(rel).replaceAll("\\", "/"))
}

export function collectUiFiles(paths, root, excludePaths = []) {
  return collectMatchingFiles(paths, root, isUiFile, excludePaths, CLI_SKIPPED_SEGMENTS)
}

function parseAllowTokens(line) {
  return parseAllowTokensShared(line, ALLOW_DIRECTIVE_RE)
}

const REFLEX_RULE_IDS = new Set(["ui/ai-visual-tells", "ui/copy-slop", "ui/boolean-prop-hell"])

function collectReflexOverrides(lines) {
  const overridden = new Set()
  const limit = Math.min(lines.length, 20)
  for (let i = 0; i < limit; i++) {
    const m = REFLEX_OVERRIDE_RE.exec(lines[i] ?? "")
    if (m !== null && m[2].trim().length >= 3) {
      for (const id of m[1].trim().split(/[\s,]+/)) {
        if (REFLEX_RULE_IDS.has(id)) overridden.add(id)
      }
    }
    if (/stop-ai-slop-ignore-file/i.test(lines[i] ?? "")) {
      const toks = parseAllowTokens(lines[i])
      if (toks) for (const t of toks) overridden.add(t)
    }
  }
  return overridden
}

function isLineAllowed(lines, idx, ruleId, fileOverrides) {
  if (fileOverrides.has("*") || fileOverrides.has(ruleId)) return true
  const cur = parseAllowTokens(lines[idx])
  if (cur !== null && (cur.has("*") || cur.has(ruleId))) return true
  if (idx > 0) {
    const prev = lines[idx - 1] ?? ""
    if (/(?:ignore-next-line|slop-allow)/i.test(prev)) {
      const pt = parseAllowTokens(prev)
      if (pt !== null && (pt.has("*") || pt.has(ruleId))) return true
    }
  }
  return false
}

function firstColorToken(val, cssVars) {
  const direct = parseColor(val, cssVars)
  if (direct !== null) return direct
  for (const tok of String(val).split(/\s+/)) {
    const c = parseColor(tok, cssVars)
    if (c !== null) return c
  }
  return null
}

function parsePx(val) {
  const m = /^(\d+(?:\.\d+)?)px$/i.exec(String(val ?? "").trim())
  return m === null ? null : Number(m[1])
}

function asStringMap(v) {
  if (v instanceof Map) return v
  if (Array.isArray(v)) return new Map(v)
  if (v !== null && typeof v === "object") return new Map(Object.entries(v))
  return new Map()
}

function blankCssComments(text) {
  return String(text).replace(TOKEN_CSS_COMMENT_RE, (m) => m.replace(/[^\n]/g, " "))
}

function uiColorLiterals(text) {
  const out = []
  for (const m of String(text).matchAll(TOKEN_HEX_RE)) out.push(m[0].toLowerCase())
  for (const m of String(text).matchAll(TOKEN_COLORFN_RE)) out.push(m[0].toLowerCase().replace(/\s+/g, " "))
  return out
}

function iterDecls(body) {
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

function countNewlines(s) {
  let n = 0
  for (let i = 0; i < s.length; i++) if (s[i] === "\n") n++
  return n
}

function lineStartOffset(text, offset) {
  const idx = text.lastIndexOf("\n", Math.max(0, offset - 1))
  return idx === -1 ? 0 : idx + 1
}

function jsCommentBefore(text, offset) {
  const start = lineStartOffset(text, offset)
  return TOKEN_JS_COMMENT_RE.test(text.slice(start, offset))
}

function stripClassVariants(cls) {
  if (cls.startsWith("!")) cls = cls.slice(1)
  const lb = cls.indexOf("[")
  const colon = cls.lastIndexOf(":")
  if (colon !== -1 && (lb === -1 || colon < lb)) return cls.slice(colon + 1)
  return cls
}

function classHasLeaf(base, leaf) {
  if (base === leaf || base.endsWith("-" + leaf)) return true
  if (leaf.length <= 3 && base.length > leaf.length && base.endsWith(leaf)) {
    const before = base[base.length - leaf.length - 1]
    return before !== undefined && !/[A-Za-z0-9]/.test(before)
  }
  return false
}

function tokenDriftCtx(projectCtx, localVars, rel) {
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

function camelToKebab(prop) {
  return prop.replace(TOKEN_CAMEL_PROP_RE, "$1-$2").toLowerCase()
}

function parseCssBlocks(text, baseLine = 0) {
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

function parseDeclarations(body) {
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

function checkContrastBlock(props, lineNo, cssVars, push, projectCtx) {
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

function blankMarkupComments(lines) {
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
      const c2 = raw.indexOf("/*", pos)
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

function blankScriptStyleBlocks(text) {
  return String(text).replace(SCRIPT_STYLE_BLOCK_RE, (m) => m.replace(/[^\n]/g, " "))
}

// Length-preserving string blanking: fake markup inside quoted text must stay invisible to tag scans.
function blankJsStringContents(text) {
  const chars = String(text).split("")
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

function normalizeVisibleCopy(value) {
  return String(value).replace(/&nbsp;/gi, " ").replace(/\s+/g, " ").trim()
}

function visibleCopySegments(text) {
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

function trimCtaNoise(value) {
  let start = 0
  let end = value.length
  while (start < end && CTA_EDGE_NOISE.has(value[start])) start++
  while (end > start && CTA_EDGE_NOISE.has(value[end - 1])) end--
  return value.slice(start, end)
}

function normalizeCtaText(inner) {
  const stripped = String(inner).replace(HTML_TAG_STRIP_RE, " ")
  return trimCtaNoise(normalizeVisibleCopy(stripped).toLowerCase())
}

export function checkUiFile(rel, text, opts = {}) {
  const normRel = String(rel).replaceAll("\\", "/")
  const lines = text.replaceAll("\r\n", "\n").split("\n")
  const projectCtx = opts.projectCtx ?? null
  const fileOverrides = collectReflexOverrides(lines)
  const localVars = new Map(projectCtx?.cssVars ?? [])
  extractCssVarsFromText(text, localVars)
  const hasFocusVisible = /:focus-visible\b|focus-visible:/.test(text)
  const isCssLike = /\.(?:css|scss)$/i.test(normRel)
  const isMarkupLike = /\.(?:html|htm|jsx|tsx|vue|svelte|astro)$/i.test(normRel)
  const findings = []

  const push = (rule, severity, lineIdx, reason, fixHint = null) => {
    const idx = Math.max(0, Math.min(lines.length - 1, lineIdx))
    if (isLineAllowed(lines, idx, rule, fileOverrides)) return
    const f = { rel: normRel, rule, severity, lineNo: idx + 1, lines: [lines[idx] ?? ""], reason }
    if (fixHint) f.fixHint = fixHint
    findings.push(f)
  }

  // CSS blocks: WCAG contrast, tiny body font, tiny interactive touch target, outline:none
  const cssSegments = []
  if (isCssLike) {
    cssSegments.push({ offsetLine: 0, css: text })
  } else if (isMarkupLike) {
    for (const m of text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
      const offsetLine = text.slice(0, m.index).split("\n").length - 1
      cssSegments.push({ offsetLine, css: m[1] })
    }
  }
  for (const seg of cssSegments) {
    for (const block of parseCssBlocks(seg.css)) {
      if (block.selector.startsWith("@")) continue
      const props = parseDeclarations(block.body)
      const lineNo = seg.offsetLine + block.lineNo
      checkContrastBlock(props, lineNo, localVars, push, projectCtx)
      if (/(?:^|[\s,])(?:html|body|:root)(?:[\s,]|$)/i.test(block.selector)) {
        const fs = parsePx(props.get("font-size"))
        if (fs !== null && fs < 11) {
          push("ui/a11y-basics", "error", lineNo - 1, `root/body font-size ${fs}px < 11px`)
        }
      }
      if (/(?:^|[\s,])(?:button|a|\.btn|\[role=["']?button["']?\])(?:[\s,.:]|$)/i.test(block.selector)) {
        const w = parsePx(props.get("width"))
        const h = parsePx(props.get("height"))
        const minW = parsePx(props.get("min-width")) ?? 0
        const minH = parsePx(props.get("min-height")) ?? 0
        if (w !== null && h !== null && w < 44 && h < 44 && minW < 44 && minH < 44) {
          push("ui/a11y-basics", "error", lineNo - 1, `interactive target ${w}x${h}px < 44px (${block.selector})`)
        }
      }
    }
  }

  let fakeStatHits = 0
  let firstFakeStatLine = -1
  const visibleLines = isMarkupLike ? blankMarkupComments(lines) : lines
  const tasteScanText = isMarkupLike ? blankScriptStyleBlocks(visibleLines.join("\n")) : ""
  const tagScanText = isMarkupLike && /\.(?:jsx|tsx)$/i.test(normRel) ? blankJsStringContents(tasteScanText) : tasteScanText
  const copySegments = isMarkupLike ? visibleCopySegments(tasteScanText) : []
  const stockScanLines = isCssLike ? blankCssComments(text).split("\n") : visibleLines

  if (isMarkupLike) {
    for (const m of tasteScanText.matchAll(CTA_ELEMENT_RE)) {
      const ctaText = normalizeCtaText(m[1] ?? "")
      if (VAGUE_CTA_WORDS.has(ctaText)) {
        push("ui/vague-cta", "advisory", line_at_offset(tasteScanText, m.index), `bare CTA text "${ctaText}"`)
      }
    }
    for (const m of tasteScanText.matchAll(HEADING_ELEMENT_RE)) {
      if (HEADING_EMOJI_RE.test(m[1] ?? "")) {
        push("ui/emoji-heading", "advisory", line_at_offset(tasteScanText, m.index), "emoji inside heading text")
      }
    }
    const exclamationLines = []
    for (const seg of copySegments) {
      if (seg.copy.includes("!") || seg.copy.includes("！")) exclamationLines.push(seg.line)
      if (FILLER_COPY_RE.test(seg.lower)) {
        push("ui/filler-words", "advisory", seg.line, "marketing filler wording in visible copy")
      }
      if (TESTIMONIAL_TEMPLATE_RE.test(seg.lower)) {
        push("ui/testimonial-template", "advisory", seg.line, "canned testimonial praise template")
      }
    }
    if (exclamationLines.length >= 2) {
      push("ui/exclamation-density", "advisory", exclamationLines[0], `${exclamationLines.length} exclamation-marked copy fragments`)
    }
  }

  if (isMarkupLike) {
    for (const m of tagScanText.matchAll(/<img\b([^>]*)>/gi)) {
      const attrs = m[1]
      if (!/\balt\s*=/.test(attrs) && !/\{\s*\.\.\./.test(attrs) && !/\baria-hidden\s*=\s*["']true["']/i.test(attrs)) {
        const idx = line_at_offset(tagScanText, m.index)
        push("ui/a11y-basics", "error", idx, "<img> missing alt attribute")
      }
    }

    const htmlDoc = HTML_DOC_RE.exec(tagScanText)
    if (htmlDoc !== null) {
      let viewportSeen = false
      for (const m of tagScanText.matchAll(META_TAG_RE)) {
        const nm = META_NAME_ATTR_RE.exec(m[0])
        if (nm === null || nm[1].toLowerCase() !== "viewport") continue
        viewportSeen = true
        const cm = META_CONTENT_ATTR_RE.exec(m[0])
        const content = cm === null ? "" : (cm[1] ?? cm[2] ?? cm[3] ?? "")
        const idx = line_at_offset(tagScanText, m.index)
        if (VP_USER_SCALABLE_RE.test(content)) {
          push("ui/viewport-meta", "error", idx, "viewport meta disables pinch zoom (user-scalable=no)")
        } else {
          const ms = VP_MAX_SCALE_RE.exec(content)
          if (ms !== null && Number(ms[1]) <= 1) {
            push("ui/viewport-meta", "error", idx, `viewport meta caps zoom at maximum-scale=${ms[1]}`)
          }
        }
      }
      if (!viewportSeen) {
        const idx = line_at_offset(tagScanText, htmlDoc.index)
        push("ui/viewport-meta", "error", idx, 'full HTML document missing <meta name="viewport">')
      }
    }

    for (const m of tagScanText.matchAll(DEAD_LINK_RE)) {
      const hm = HREF_VALUE_RE.exec(m[0])
      const idx = line_at_offset(tagScanText, m.index)
      push("ui/dead-link", "warning", idx, `dead link href="${(hm?.[1] ?? "").trim().slice(0, 60)}"`)
    }

    const labelFor = new Set()
    for (const lm of tagScanText.matchAll(LABEL_TAG_RE)) {
      const fm = LABEL_FOR_RE.exec(lm[0])
      if (fm !== null) {
        const v = fm[1] ?? fm[2]
        if (v !== undefined) labelFor.add(v)
      }
    }
    for (const m of tagScanText.matchAll(INPUT_TAG_RE)) {
      const tag = m[0]
      if (!INPUT_PLACEHOLDER_RE.test(tag) || INPUT_TYPE_HIDDEN_RE.test(tag) || INPUT_NAME_RE.test(tag)) continue
      const idm = INPUT_ID_RE.exec(tag)
      const inputId = idm === null ? null : (idm[1] ?? idm[2])
      if (inputId !== null && labelFor.has(inputId)) continue
      const before = tagScanText.slice(0, m.index).toLowerCase()
      if (before.lastIndexOf("<label") > before.lastIndexOf("</label")) continue
      const idx = line_at_offset(tagScanText, m.index)
      push("ui/placeholder-as-label", "error", idx, "<input> relies on placeholder as its only label")
    }

    for (const m of tagScanText.matchAll(HTML_TAG_FULL_RE)) {
      if (!/\blang\s*=/.test(m[1])) {
        push("ui/a11y-basics", "error", line_at_offset(tagScanText, m.index), "<html> missing lang attribute")
      }
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? ""
    const vraw = visibleLines[i] ?? ""

    const stockLine = stockScanLines[i] ?? ""
    const stockHit = STOCK_IMAGE_RE.exec(stockLine)
    if (stockHit !== null && !TOKEN_JS_COMMENT_RE.test(stockLine.slice(0, stockHit.index))) {
      push("ui/generic-imagery", "advisory", i, `stock imagery CDN reference ${stockHit[1] ?? stockHit[0]}`)
    }

    if (PLACEHOLDER_RE.test(vraw)) {
      push("ui/placeholder-asset", "error", i, raw.trim().slice(0, 80))
    }

    if (MOTION_ALL_RE.test(raw)) {
      push("ui/motion-perf", "error", i, "avoid `all` in transition / will-change")
    } else if (MOTION_LAYOUT_RE.test(raw)) {
      push("ui/motion-perf", "error", i, "layout-thrashing property animated in transition")
    }

    if (!hasFocusVisible && /\boutline\s*:\s*(?:none|0)\b/i.test(raw)) {
      push("ui/a11y-basics", "error", i, "outline removed without :focus-visible fallback")
    }

    if (isMarkupLike) {
      const inlineStyle = /\bstyle\s*=\s*"([^"]+)"/i.exec(raw)
      if (inlineStyle !== null) {
        const props = parseDeclarations(inlineStyle[1])
        checkContrastBlock(props, i + 1, localVars, push, projectCtx)
      }
      const jsxStyle = /color\s*:\s*["']([^"']+)["'][^}\n]*backgroundColor\s*:\s*["']([^"']+)["']|backgroundColor\s*:\s*["']([^"']+)["'][^}\n]*color\s*:\s*["']([^"']+)["']/i.exec(raw)
      if (jsxStyle !== null) {
        const fgRaw = jsxStyle[1] ?? jsxStyle[4]
        const bgRaw = jsxStyle[2] ?? jsxStyle[3]
        const props = new Map([
          ["color", fgRaw],
          ["background-color", bgRaw],
        ])
        checkContrastBlock(props, i + 1, localVars, push, projectCtx)
      }
    }

    // Reflex: AI visual tells (respecting DESIGN.md / uiAllowTokens waivers)
    const allow = projectCtx?.allowTokens ?? new Set()
    const tellFix = buildProjectFixHint("ui/ai-visual-tells", projectCtx, null)
    if (!allow.has("gradient-text") && GRADIENT_TEXT_RE.test(raw)) {
      push("ui/ai-visual-tells", "warning", i, "gradient text cliché", tellFix)
    } else if (!allow.has("purple") && !allow.has("indigo") && !allow.has("violet") && PURPLE_WASH_RE.test(raw)) {
      push("ui/ai-visual-tells", "warning", i, "purple/indigo default AI gradient wash", tellFix)
    } else if (CARD_STRIPE_RE.test(raw)) {
      push("ui/ai-visual-tells", "warning", i, "generic card border-left accent stripe", tellFix)
    } else if (!allow.has("bounce") && BOUNCE_BEZIER_RE.test(raw)) {
      push("ui/ai-visual-tells", "warning", i, "overshoot bounce cubic-bezier", tellFix)
    } else if (!allow.has("dark-glow") && NEON_GLOW_RE.test(raw)) {
      push("ui/ai-visual-tells", "warning", i, "heavy neon dark-glow box-shadow", tellFix)
    } else if (BIG_RADIUS_RE.test(raw) && !/(?:pill|badge|avatar|circle|chip|toggle|switch|rounded-full)/i.test(raw)) {
      push("ui/ai-visual-tells", "warning", i, "excessive border-radius >= 40px on container", tellFix)
    } else if (isMarkupLike && EMOJI_ICON_RE.test(raw)) {
      push("ui/ai-visual-tells", "warning", i, "raw emoji used inside icon container", tellFix)
    }

    // Reflex: Copy slop
    if (isMarkupLike) {
      if (COPY_OOPS_RE.test(vraw)) push("ui/copy-slop", "warning", i, "generic 'Oops!' error copy")
      else if (COPY_LIVE_CLOCK_RE.test(vraw)) push("ui/copy-slop", "warning", i, "fake 'LIVE 09:41' status badge")
      else if (COPY_BENEFIT_RE.test(vraw)) push("ui/copy-slop", "warning", i, "generic AI benefit-speak copy")
      if (COPY_FAKE_STAT_RE.test(vraw)) {
        fakeStatHits++
        if (firstFakeStatLine === -1) firstFakeStatLine = i
      }
      if (TODO_WORD_RE.test(vraw)) {
        const tm = TODO_TEXT_RE.exec(vraw)
        const lineTodo = LINE_TODO_RE.test(vraw)
        const textTodo = tm !== null && !TODO_LINE_COMMENT_RE.test(tm[0].slice(0, tm[0].search(TODO_WORD_RE)))
        if (textTodo || lineTodo) {
          push("ui/placeholder-asset", "warning", i, "visible TODO/FIXME left in rendered text")
        }
      }
      const nm = PLACEHOLDER_NAME_RE.exec(vraw)
      if (nm !== null && !TODO_LINE_COMMENT_RE.test(vraw.slice(0, nm.index))) {
        push("ui/placeholder-asset", "warning", i, "placeholder persona name (John/Jane Doe)")
      }
    }
  }

  if (fakeStatHits >= 2 && firstFakeStatLine !== -1) {
    push("ui/copy-slop", "warning", firstFakeStatLine, `${fakeStatHits} cliché KPI/stat callouts (99.9% / 10x / 10,000+)`)
  }

  // Reflex: Boolean prop proliferation in JSX/TSX/Vue/Svelte components
  if (/\.(?:jsx|tsx|vue|svelte)$/i.test(normRel)) {
    const propsBlockRe = /(?:interface\s+\w*Props\b[^{]*\{|type\s+\w*Props\b[^=]*=\s*\{)([\s\S]{0,1500}?)\}/g
    for (const m of text.matchAll(propsBlockRe)) {
      const body = m[1]
      const boolTyped = [...body.matchAll(/(\w+)\??\s*:\s*boolean\b/g)].map((x) => x[1])
      const boolNamed = [...body.matchAll(PROP_BOOL_NAME_RE)].map((x) => x[0])
      const distinct = new Set([...boolTyped, ...boolNamed])
      if (distinct.size >= 5) {
        const lineIdx = text.slice(0, m.index).split("\n").length - 1
        push("ui/boolean-prop-hell", "warning", lineIdx, `${distinct.size} boolean props (${[...distinct].slice(0, 5).join(", ")})`)
      }
    }
  }

  // Token drift: literals outside the declared palette/scale, dangling var() refs
  const tok = tokenDriftCtx(projectCtx, localVars, normRel)
  if (tok !== null) {
    const scanText = isCssLike ? blankCssComments(text) : isMarkupLike || /\.svg$/i.test(normRel) ? blankMarkupComments(lines).join("\n") : text
    let fileHasTokenRef = false
    for (const _ of scanText.matchAll(TOKEN_VAR_USE_RE)) {
      fileHasTokenRef = true
      break
    }
    const lineEvents = new Map()
    const addLit = (idx, kind, lit, scale = false, px = null) => {
      if (!lineEvents.has(idx)) lineEvents.set(idx, { colors: [], dims: [] })
      const ev = lineEvents.get(idx)
      if (kind === "color") ev.colors.push(lit)
      else ev.dims.push({ lit, scale, px })
    }
    const addDecls = (prop, value, idx) => {
      const p = String(prop).trim().toLowerCase()
      if (p === "" || p.startsWith("--")) return
      const clean = String(value).replace(TOKEN_URL_STRIP_RE, " ")
      for (const lit of uiColorLiterals(clean)) addLit(idx, "color", lit)
      if (TOKEN_DIM_PROP_RE.test(p)) {
        for (const m of clean.matchAll(TOKEN_PX_RE)) {
          const px = Math.abs(Number(m[1])) * (m[2].toLowerCase() === "rem" ? 16 : 1)
          if (px >= 4) addLit(idx, "dim", m[0], TOKEN_SCALE_PROP_RE.test(p), Math.round(px * 100))
        }
      }
    }

    for (const seg of cssSegments) {
      for (const block of parseCssBlocks(seg.css)) {
        const body = blankCssComments(block.body)
        const baseIdx = seg.offsetLine + block.lineNo - 1
        for (const d of iterDecls(body)) {
          addDecls(d.prop, d.value, baseIdx + countNewlines(body.slice(0, d.off)))
        }
      }
    }

    if (isMarkupLike) {
      for (const m of scanText.matchAll(TOKEN_STYLE_ATTR_RE)) {
        if (jsCommentBefore(scanText, m.index)) continue
        const idx = line_at_offset(scanText, m.index)
        for (const d of iterDecls(m[1] ?? m[2] ?? "")) addDecls(d.prop, d.value, idx)
      }
      for (const m of scanText.matchAll(TOKEN_STYLE_OBJ_RE)) {
        if (jsCommentBefore(scanText, m.index)) continue
        const idx = line_at_offset(scanText, m.index)
        const inner = m[1]
        for (const pm of inner.matchAll(TOKEN_STYLE_PAIR_RE)) {
          const prop = camelToKebab(pm[1])
          const raw = pm[2] ?? pm[3] ?? pm[4] ?? (pm[5] !== undefined ? `${pm[5]}px` : "")
          addDecls(prop, raw, idx)
        }
      }
      for (const m of scanText.matchAll(TOKEN_CLASS_RE)) {
        if (jsCommentBefore(scanText, m.index)) continue
        const idx = line_at_offset(scanText, m.index)
        const attr = m[1] ?? m[2] ?? m[3] ?? m[4] ?? ""
        const strings = m[4] !== undefined
          ? [...attr.matchAll(TOKEN_QUOTED_RE)].map((q) => q[1] ?? q[2] ?? q[3] ?? "")
          : [attr]
        for (const s of strings) {
          for (const rawCls of s.split(/\s+/)) {
            if (rawCls === "") continue
            const cls = stripClassVariants(rawCls)
            if (cls === "") continue
            const arb = TOKEN_ARBITRARY_RE.exec(cls)
            if (arb !== null) {
              const [, prefix, innerRaw] = arb
              const inner = innerRaw.trim()
              for (const lit of uiColorLiterals(inner)) {
                if (TOKEN_COLOR_UTIL_RE.test(prefix)) addLit(idx, "color", lit)
              }
              const dm = TOKEN_ARB_DIM_RE.exec(inner)
              if (dm !== null) {
                const px = Math.abs(Number(dm[1])) * (dm[2].toLowerCase() === "rem" ? 16 : 1)
                if (px >= 4 && TOKEN_DIM_UTIL_RE.test(prefix)) {
                  addLit(idx, "dim", dm[0], TOKEN_SCALE_UTIL_RE.test(prefix) || TOKEN_RADIUS_UTIL_RE.test(prefix), Math.round(px * 100))
                }
              }
              continue
            }
            const base = cls.split("/")[0]
            if (tok.leaves.size > 0) {
              for (const leaf of tok.leaves) {
                if (classHasLeaf(base, leaf)) {
                  fileHasTokenRef = true
                  break
                }
              }
            }
          }
        }
      }
    }

    const tokenFix = (rule) => buildProjectFixHint(rule, projectCtx, null)
    const hardcoded = !tok.isTheme && tok.tokenCount >= 3 && fileHasTokenRef
    const undeclared = !tok.isTheme && tok.colorKeys.size >= 3
    const scaleDrift = !tok.isTheme && tok.dims.size >= 4
    const reported = new Set()
    const emit = (rule, severity, idx, reason) => {
      const key = `${rule}${idx}`
      if (reported.has(key)) return
      reported.add(key)
      push(rule, severity, idx, reason, tokenFix(rule))
    }
    for (const [idxStr, ev] of [...lineEvents.entries()].sort((a, b) => a[0] - b[0])) {
      const idx = Number(idxStr)
      if (hardcoded) {
        if (ev.colors.length > 0) emit("ui/token-hardcoded", "warning", idx, `hardcoded color literal ${ev.colors[0]}`)
        else if (ev.dims.length > 0) emit("ui/token-hardcoded", "warning", idx, `hardcoded dimension literal ${ev.dims[0].lit}`)
      }
      if (undeclared) {
        for (const lit of ev.colors) {
          const c = parseColor(lit, localVars)
          if (c === null) continue
          const spread = Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b)
          if (spread <= 24) continue
          if (!tok.colorKeys.has(`${c.r},${c.g},${c.b}`)) {
            emit("ui/token-undeclared", "warning", idx, `color literal ${lit} is not in the declared palette`)
            break
          }
        }
      }
      if (scaleDrift) {
        for (const d of ev.dims) {
          if (d.scale && !tok.dims.has(d.px)) {
            emit("ui/token-scale-drift", "advisory", idx, `spacing value ${d.lit} does not match the declared scale`)
            break
          }
        }
      }
    }

    if (tok.infra) {
      const seenNames = new Set()
      for (const m of scanText.matchAll(TOKEN_VAR_REF_RE)) {
        if (isMarkupLike && jsCommentBefore(scanText, m.index)) continue
        const name = m[1]
        if (localVars.has(name) || tok.tokMap.has(name) || seenNames.has(name)) continue
        seenNames.add(name)
        const idx = line_at_offset(scanText, m.index)
        push("ui/token-broken-ref", "warning", idx, `var(${name}) is not defined in project tokens or local styles`, tokenFix("ui/token-broken-ref"))
      }
    }
  }

  return findings
}

function line_at_offset(text, offset) {
  let n = 0
  for (let i = 0; i < offset && i < text.length; i++) if (text.charCodeAt(i) === 10) n++
  return n
}

export function checkUi(paths, root, opts = {}) {
  const excludePaths = opts.excludePaths ?? []
  const genCtx = opts.genCtx ?? null
  const changedFiles = opts.changedFiles instanceof Set ? opts.changedFiles : null
  const projectCtx = loadProjectDesignContext(root, opts.uiAllowTokens ?? [])
  const files = collectUiFiles(paths, root, excludePaths)
  const findings = []
  for (const problem of projectCtx.problems ?? []) {
    findings.push({
      rel: problem.rel,
      rule: "ui/token-file-unparseable",
      severity: "advisory",
      lineNo: 1,
      lines: [],
      reason: `token file ${problem.rel} is not valid JSON (${problem.detail}); its tokens are treated as absent`,
      fixHint: `fix the JSON syntax in ${problem.rel} or delete the file so token analysis matches reality`,
    })
  }
  for (const file of files) {
    const rel = toRel(root, file)
    if (changedFiles !== null && !changedFiles.has(rel)) continue
    const text = readScannable(file)
    if (text === null) continue
    if (isGeneratedFile(rel, text, genCtx)) continue
    findings.push(...checkUiFile(rel, text, { projectCtx }))
  }
  return findings
}
