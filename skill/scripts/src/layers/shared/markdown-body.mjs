const FENCE_RE = /^(`{3,}|~{3,})/

export function createMarkdownBodyState(lines) {
  return { inFrontmatter: lines[0]?.trim() === "---", inFence: false, fenceChar: "" }
}

/** "body" keeps the line; "fence" marks a delimiter; anything else is skipped. */
export function markdownBodyStep(state, index, trimmed) {
  if (state.inFrontmatter) {
    if (index > 0 && trimmed === "---") state.inFrontmatter = false
    return "skip"
  }
  const fenceMatch = FENCE_RE.exec(trimmed)
  if (fenceMatch !== null) {
    if (!state.inFence) {
      state.inFence = true
      state.fenceChar = fenceMatch[1][0]
    } else if (fenceMatch[1][0] === state.fenceChar) {
      state.inFence = false
      state.fenceChar = ""
    }
    return "fence"
  }
  return state.inFence ? "skip" : "body"
}
