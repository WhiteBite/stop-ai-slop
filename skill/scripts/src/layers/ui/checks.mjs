import { existsSync, readdirSync, statSync } from "node:fs"
import { join, resolve } from "node:path"
import { isExcludedPath, toRel } from "../../runtime/paths.mjs"
import { CLI_SKIPPED_SEGMENTS } from "../../profiles.mjs"
import { readScannable } from "../../runtime/diskio.mjs"
import { isGeneratedFile } from "../../generated.mjs"
import { contrastRatio, parseColor } from "./wcag.mjs"
import { buildProjectFixHint, extractCssVarsFromText, loadProjectDesignContext } from "./tokens.mjs"

export const UI_EXT_RE = /\.(?:html|htm|css|scss|jsx|tsx|vue|svelte|astro|svg)$/i

const ALLOW_DIRECTIVE_RE = /(?:data-slop-allow=["']([^"']+)["']|--slop-allow\s*:\s*([^;}\n]+)|slop-allow\s*:\s*([^*\n]+)|stop-ai-slop-ignore-(?:line|next-line|file)(?:\s+([a-z0-9_/, -]+))?)/i
const REFLEX_OVERRIDE_RE = /reflex-override\s*:\s*([a-z0-9_/,-]+(?:\s*,\s*[a-z0-9_/,-]+)*)\s+(?:—|--|-|:)\s*(\S.+?)(?:\*\/|$)/i

const PLACEHOLDER_RE = /\blorem\s+ipsum\b|picsum\.photos|pravatar\.cc|via\.placeholder\.com|placehold\.co\b|<img\b[^>]*\bsrc\s*=\s*["']\s*["']/i
const MOTION_ALL_RE = /\b(?:transition(?:-property)?|will-change)\s*:\s*all\b/i
const MOTION_LAYOUT_RE = /\btransition(?:-property)?\s*:[^;}\n]*\b(?:width|height|top|left|right|bottom|margin|padding)\b/i

const GRADIENT_TEXT_RE = /(?:bg-clip-text[^"'\n]*text-transparent|text-transparent[^"'\n]*bg-clip-text|-webkit-background-clip\s*:\s*text)/i
const PURPLE_WASH_RE = /\b(?:from-(?:purple|indigo|violet)-[4-7]00[^"'\n]*to-(?:indigo|purple|fuchsia|pink)-[4-7]00|linear-gradient\([^)]*(?:#(?:6366f1|8b5cf6|a855f7|7c3aed|4f46e5)|purple|indigo)[^)]*(?:#(?:6366f1|8b5cf6|a855f7|7c3aed|4f46e5|ec4899)|indigo|violet|fuchsia))/i
const CARD_STRIPE_RE = /\bborder-l-[248]\b[^"'\n]*\brounded\b|\brounded\b[^"'\n]*\bborder-l-[248]\b/
const BOUNCE_BEZIER_RE = /cubic-bezier\(\s*[\d.]+\s*,\s*(?:-0\.\d+|1\.[2-9]\d*)\s*,/
const NEON_GLOW_RE = /box-shadow\s*:[^;}\n]*\b0(?:px)?\s+0(?:px)?\s+(?:[3-9]\d|\d{3,})px\b/i
const BIG_RADIUS_RE = /border-radius\s*:\s*([4-9]\d|\d{3,})px\b/i
const EMOJI_ICON_RE = /<(?:span|i|div)\b[^>]*class=["'][^"']*icon[^"']*["'][^>]*>\s*[\u{1F300}-\u{1FAFF}]/u

const COPY_OOPS_RE = />\s*Oops!\s*(?:Something went wrong)?/i
const COPY_LIVE_CLOCK_RE = /\bLIVE\s+09:41\b/
const COPY_BENEFIT_RE = /\b(?:supercharge\s+your\s+workflow|unlock\s+the\s+power\s+of|revolutionize\s+your|seamless\s+experience|elevate\s+your\s+(?:productivity|workflow|experience))\b/i
const COPY_FAKE_STAT_RE = /\b(?:99\.9%|10x\s+(?:faster|better)|10,000\+\s+(?:users|teams|customers))\b/i

const PROP_BOOL_NAME_RE = /\b(?:is|has|show|hide|can|with|no|enable|disable)[A-Z][A-Za-z0-9]*/g

export function isUiFile(rel) {
  return UI_EXT_RE.test(String(rel).replaceAll("\\", "/"))
}

export function collectUiFiles(paths, root, excludePaths = []) {
  const out = new Set()
  const walk = (dir) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = join(dir, entry.name)
      const rel = toRel(root, full)
      if (entry.isDirectory()) {
        if (CLI_SKIPPED_SEGMENTS.has(entry.name) || isExcludedPath(rel, excludePaths)) continue
        walk(full)
      } else if (isUiFile(rel) && !isExcludedPath(rel, excludePaths)) {
        out.add(full)
      }
    }
  }
  for (const p of paths) {
    const abs = resolve(root, p)
    if (!existsSync(abs)) continue
    if (statSync(abs).isDirectory()) walk(abs)
    else if (isUiFile(toRel(root, abs)) && !isExcludedPath(toRel(root, abs), excludePaths)) out.add(abs)
  }
  return [...out].sort()
}

function parseAllowTokens(line) {
  const m = ALLOW_DIRECTIVE_RE.exec(line ?? "")
  if (m === null) return null
  const body = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? "").trim()
  if (body === "") return new Set(["*"])
  return new Set(body.split(/[\s,]+/).filter(Boolean))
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

  if (isMarkupLike) {
    for (const m of text.matchAll(/<img\b([^>]*)>/gi)) {
      const attrs = m[1]
      if (!/\balt\s*=/.test(attrs) && !/\{\s*\.\.\./.test(attrs) && !/\baria-hidden\s*=\s*["']true["']/i.test(attrs)) {
        const idx = text.slice(0, m.index).split("\n").length - 1
        push("ui/a11y-basics", "error", idx, "<img> missing alt attribute")
      }
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? ""

    if (PLACEHOLDER_RE.test(raw)) {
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
      if (/<html\b([^>]*)>/i.test(raw)) {
        const hm = /<html\b([^>]*)>/i.exec(raw)
        if (hm !== null && !/\blang\s*=/.test(hm[1])) {
          push("ui/a11y-basics", "error", i, "<html> missing lang attribute")
        }
      }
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
      if (COPY_OOPS_RE.test(raw)) push("ui/copy-slop", "warning", i, "generic 'Oops!' error copy")
      else if (COPY_LIVE_CLOCK_RE.test(raw)) push("ui/copy-slop", "warning", i, "fake 'LIVE 09:41' status badge")
      else if (COPY_BENEFIT_RE.test(raw)) push("ui/copy-slop", "warning", i, "generic AI benefit-speak copy")
      if (COPY_FAKE_STAT_RE.test(raw)) {
        fakeStatHits++
        if (firstFakeStatLine === -1) firstFakeStatLine = i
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

  return findings
}

export function checkUi(paths, root, opts = {}) {
  const excludePaths = opts.excludePaths ?? []
  const genCtx = opts.genCtx ?? null
  const changedFiles = opts.changedFiles instanceof Set ? opts.changedFiles : null
  const projectCtx = loadProjectDesignContext(root, opts.uiAllowTokens ?? [])
  const files = collectUiFiles(paths, root, excludePaths)
  const findings = []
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
