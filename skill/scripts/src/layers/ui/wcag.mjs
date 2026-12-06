export const NAMED_COLORS = {
  white: [255, 255, 255, 1],
  black: [0, 0, 0, 1],
  transparent: [0, 0, 0, 0],
  gray: [128, 128, 128, 1],
  grey: [128, 128, 128, 1],
  lightgray: [211, 211, 211, 1],
  lightgrey: [211, 211, 211, 1],
  darkgray: [169, 169, 169, 1],
  darkgrey: [169, 169, 169, 1],
  silver: [192, 192, 192, 1],
  dimgray: [105, 105, 105, 1],
  red: [255, 0, 0, 1],
  blue: [0, 0, 255, 1],
  green: [0, 128, 0, 1],
  yellow: [255, 255, 0, 1],
  orange: [255, 165, 0, 1],
  purple: [128, 0, 128, 1],
  indigo: [75, 0, 130, 1],
  cyan: [0, 255, 255, 1],
  magenta: [255, 0, 255, 1],
  navy: [0, 0, 128, 1],
  teal: [0, 128, 128, 1],
  maroon: [128, 0, 0, 1],
  olive: [128, 128, 0, 1],
  lime: [0, 255, 0, 1],
  aqua: [0, 255, 255, 1],
  fuchsia: [255, 0, 255, 1],
  rebeccapurple: [102, 51, 153, 1],
  slategray: [112, 128, 144, 1],
  whitesmoke: [245, 245, 245, 1],
  ghostwhite: [248, 248, 255, 1],
  ivory: [255, 255, 240, 1],
}

export const CSS_IMPORTANT_RE = /\s*!important\s*$/i
export const CSS_VAR_RE = /^var\(\s*(--[A-Za-z0-9_-]+)(?:\s*,\s*([^)]+))?\s*\)$/
export const CSS_HEX_RE = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
export const CSS_RGB_RE = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i
export const CSS_HSL_RE = /^hsla?\(\s*([\d.]+)(?:deg)?\s*[,\s]\s*([\d.]+)%\s*[,\s]\s*([\d.]+)%(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i

function clamp255(n) {
  return Math.max(0, Math.min(255, n))
}

function hslToRgb(h, s, l) {
  const sn = Math.max(0, Math.min(100, s)) / 100
  const ln = Math.max(0, Math.min(100, l)) / 100
  const c = (1 - Math.abs(2 * ln - 1)) * sn
  const hp = (((h % 360) + 360) % 360) / 60
  const x = c * (1 - Math.abs((hp % 2) - 1))
  let r1 = 0
  let g1 = 0
  let b1 = 0
  if (hp < 1) [r1, g1, b1] = [c, x, 0]
  else if (hp < 2) [r1, g1, b1] = [x, c, 0]
  else if (hp < 3) [r1, g1, b1] = [0, c, x]
  else if (hp < 4) [r1, g1, b1] = [0, x, c]
  else if (hp < 5) [r1, g1, b1] = [x, 0, c]
  else [r1, g1, b1] = [c, 0, x]
  const m = ln - c / 2
  return [Math.round((r1 + m) * 255), Math.round((g1 + m) * 255), Math.round((b1 + m) * 255)]
}

export function parseColor(raw, cssVars = null) {
  if (typeof raw !== "string") return null
  let s = raw
  const seen = new Set()
  for (;;) {
    if (typeof s !== "string") return null
    s = s.trim().replace(CSS_IMPORTANT_RE, "").trim()
    const varMatch = CSS_VAR_RE.exec(s)
    if (varMatch === null) break
    const resolved = cssVars?.get(varMatch[1])
    if (resolved) {
      if (seen.has(varMatch[1]) || seen.size >= 256) return null
      seen.add(varMatch[1])
      s = resolved
    } else if (varMatch[2]) s = varMatch[2]
    else return null
  }
  const lower = s.toLowerCase()
  if (Object.hasOwn(NAMED_COLORS, lower)) {
    const [r, g, b, a] = NAMED_COLORS[lower]
    return { r, g, b, a }
  }
  const hex = CSS_HEX_RE.exec(lower)
  if (hex !== null) {
    const h = hex[1]
    if (h.length === 3 || h.length === 4) {
      const r = Number.parseInt(h[0] + h[0], 16)
      const g = Number.parseInt(h[1] + h[1], 16)
      const b = Number.parseInt(h[2] + h[2], 16)
      const a = h.length === 4 ? Number.parseInt(h[3] + h[3], 16) / 255 : 1
      return { r, g, b, a }
    }
    const r = Number.parseInt(h.slice(0, 2), 16)
    const g = Number.parseInt(h.slice(2, 4), 16)
    const b = Number.parseInt(h.slice(4, 6), 16)
    const a = h.length === 8 ? Number.parseInt(h.slice(6, 8), 16) / 255 : 1
    return { r, g, b, a }
  }
  const rgb = CSS_RGB_RE.exec(lower)
  if (rgb !== null) {
    const aRaw = rgb[4]
    const a = aRaw === undefined ? 1 : aRaw.endsWith("%") ? Number(aRaw.slice(0, -1)) / 100 : Number(aRaw)
    if (Number.isNaN(a)) return null
    return { r: clamp255(Number(rgb[1])), g: clamp255(Number(rgb[2])), b: clamp255(Number(rgb[3])), a: Math.max(0, Math.min(1, a)) }
  }
  const hsl = CSS_HSL_RE.exec(lower)
  if (hsl !== null) {
    const [r, g, b] = hslToRgb(Number(hsl[1]), Number(hsl[2]), Number(hsl[3]))
    const aRaw = hsl[4]
    const a = aRaw === undefined ? 1 : aRaw.endsWith("%") ? Number(aRaw.slice(0, -1)) / 100 : Number(aRaw)
    if (Number.isNaN(a)) return null
    return { r, g, b, a: Math.max(0, Math.min(1, a)) }
  }
  return null
}

function linearizeChannel(channel255) {
  const c = channel255 / 255
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}

export function relativeLuminance(rgb) {
  return 0.2126 * linearizeChannel(rgb.r) + 0.7152 * linearizeChannel(rgb.g) + 0.0722 * linearizeChannel(rgb.b)
}

export function compositeOver(fg, bg) {
  const a = fg.a ?? 1
  if (a >= 1) return { r: fg.r, g: fg.g, b: fg.b, a: 1 }
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  }
}

export function contrastRatio(fg, bg) {
  if (!fg || !bg || (bg.a ?? 1) === 0 || (fg.a ?? 1) === 0) return null
  const effFg = compositeOver(fg, bg)
  const l1 = relativeLuminance(effFg)
  const l2 = relativeLuminance(bg)
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}
