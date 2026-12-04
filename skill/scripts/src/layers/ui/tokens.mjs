import { readAuxText } from "../../ops/file-state/aux-text.mjs"
import { parseUnambiguousJson } from "../../gate/json.mjs"
import { join } from "node:path"

const THEME_CANDIDATES = [
  "DESIGN.md",
  "docs/DESIGN.md",
  "design.json",
  "tokens.json",
  "tokens.css",
  "styles/tokens.css",
  "tailwind.config.ts",
  "tailwind.config.js",
  "tailwind.config.mjs",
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

export function loadProjectDesignContext(root, uiAllowTokens = []) {
  const cssVars = new Map()
  const allowTokens = new Set(uiAllowTokens.map((t) => String(t).toLowerCase()))
  const sources = []
  let designMd = null

  if (root) {
    for (const rel of THEME_CANDIDATES) {
      const abs = join(root, rel)
      const input = readAuxText(abs, `design token ${rel}`)
      if (input === null) continue
      const raw = input.text
      sources.push(rel)
      if (rel.endsWith("DESIGN.md")) {
        designMd = rel
        for (const m of raw.matchAll(/#[0-9a-f]{3,8}\b|`(--[A-Za-z0-9_-]+)`|\b(purple|indigo|violet|gradient-text|dark-glow|bounce)\b/gi)) {
          allowTokens.add((m[1] ?? m[0]).toLowerCase())
        }
      } else if (rel.endsWith(".css")) {
        extractCssVarsFromText(raw, cssVars)
      } else if (rel.endsWith(".json")) {
        try {
          const parsed = parseUnambiguousJson(raw)
          const walk = (obj, prefix) => {
            if (!obj || typeof obj !== "object") return
            for (const [k, v] of Object.entries(obj)) {
              if (typeof v === "string") cssVars.set(`--${prefix}${k}`, v)
              else if (v && typeof v === "object" && typeof v.$value === "string") cssVars.set(`--${prefix}${k}`, v.$value)
              else if (v && typeof v === "object") walk(v, `${prefix}${k}-`)
            }
          }
          walk(parsed, "")
        } catch {
          // invalid JSON token file ignored
        }
      }
    }
  }

  return { cssVars, allowTokens, sources, designMd }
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
  return fallback
}
