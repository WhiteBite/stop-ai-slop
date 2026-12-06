import { isCommentLine } from "../profiles.mjs"

export function makeLineClassifier(profile) {
  let blockClose = null
  let docClose = null
  return (raw) => {
    const trimmed = raw.trim()
    if (docClose !== null) {
      if (docClose === "" || trimmed.includes(docClose)) docClose = null
      return "doc"
    }
    if (blockClose !== null) {
      if (trimmed.includes(blockClose)) blockClose = null
      return "comment"
    }
    if (trimmed === "") return "blank"
    for (const d of profile.doc ?? []) {
      if (d.openRe.test(trimmed)) {
        if (d.close !== "") {
          const after = trimmed.slice(trimmed.match(d.openRe)[0].length)
          if (!after.includes(d.close)) docClose = d.close
        }
        return "doc"
      }
    }
    for (const [open, close] of profile.blocks ?? []) {
      if (trimmed.startsWith(open)) {
        const after = trimmed.slice(open.length)
        if (!after.includes(close)) blockClose = close
        return "comment"
      }
    }
    if (isCommentLine(trimmed, profile)) return "comment"
    return "code"
  }
}
