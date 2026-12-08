import { makeClassify } from "../profiles.mjs"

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
