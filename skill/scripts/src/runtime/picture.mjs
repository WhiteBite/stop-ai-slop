export function supportsColor(stream = process.stdout) {
  if (process.env.NO_COLOR !== undefined && process.env.NO_COLOR !== "") return false
  if (process.env.FORCE_COLOR !== undefined && process.env.FORCE_COLOR !== "0" && process.env.FORCE_COLOR !== "") return true
  return Boolean(stream && stream.isTTY)
}

export function createPaint(enabled = false) {
  if (!enabled) {
    const id = (s) => String(s)
    return { red: id, yellow: id, green: id, cyan: id, dim: id, bold: id }
  }
  const wrap = (code) => (s) => `\x1b[${code}m${s}\x1b[0m`
  return {
    red: wrap("31"),
    yellow: wrap("33"),
    green: wrap("32"),
    cyan: wrap("36"),
    dim: wrap("2"),
    bold: wrap("1"),
  }
}

export function drawCircle(steps, rest = 0, paint = createPaint(false)) {
  if (!Array.isArray(steps) || steps.length === 0) return ""
  const out = []
  const lastIdx = steps.length - 1
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i]
    const prefix = i === 0 ? "  " : `${"  ".repeat(i)}└─▶ `
    const note = s.note ? paint.dim(` (${s.note})`) : ""
    out.push(`${prefix}${paint.bold(s.from)}${note}`)
  }
  const closing = steps[lastIdx]
  const backLabel = closing.cutHint ? ` (${closing.cutHint})` : ""
  out.push(`  ${paint.red("━━━▶")} ${paint.bold(steps[0].from)}${paint.red(backLabel)}`)
  if (rest > 0) out.push(paint.dim(`  + ${rest} more module(s) in this strongly connected component`))
  return out.join("\n")
}

export function drawBar(rows, limit, paint = createPaint(false)) {
  if (!Array.isArray(rows) || rows.length === 0) return ""
  const cap = 40
  const maxVal = Math.max(limit, ...rows.map((r) => r.value), 1)
  const scale = maxVal > cap ? cap / maxVal : 1
  const limitCol = Math.max(1, Math.min(cap, Math.round(limit * scale)))
  const labelW = Math.min(28, Math.max(...rows.map((r) => r.label.length), 6))
  const out = []
  for (const r of rows) {
    const label = r.label.length > labelW ? "…" + r.label.slice(-(labelW - 1)) : r.label.padEnd(labelW)
    const filled = Math.max(1, Math.round(r.value * scale))
    const clipped = Math.min(filled, cap)
    const over = r.value > limit
    const before = "█".repeat(Math.min(clipped, limitCol))
    const after = clipped > limitCol ? "█".repeat(clipped - limitCol) : ""
    const pad = clipped < limitCol ? " ".repeat(limitCol - clipped) : ""
    const overflow = filled > cap ? "⋯" : ""
    const bar = over
      ? `${paint.dim(before)}${paint.yellow("│")}${paint.red(after + overflow)}`
      : `${paint.green(before)}${pad}${paint.dim("│")}`
    const stat = over ? paint.red(`${r.value}/${limit}`) : paint.dim(`${r.value}/${limit}`)
    out.push(`  ${label} ${bar} ${stat}`)
  }
  return out.join("\n")
}
