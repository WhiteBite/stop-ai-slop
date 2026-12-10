#!/usr/bin/env node
import { fileURLToPath } from "node:url"
import { profileFor, PROFILES, inlineMarkerAt, isCommentLine } from "../src/profiles.mjs"
import { makeLineClassifier } from "../src/runtime/classify.mjs"
import { directiveHead } from "../src/markers.mjs"
import { layeredKnownRule, parseDirective } from "../src/layers/shared/suppression.mjs"
import { stripCommentMarker } from "../src/profiles.mjs"
import { runGenerator } from "../lib/run-generator.mjs"

const target = fileURLToPath(new URL("../../../tests/oracle/v2-unused-ignore-directives.tsv", import.meta.url))
const hex = (s) => Buffer.from(s, "utf8").toString("hex") || "-"

// Mirrors extractDirectives + neutralizeDirectiveLines from src/integrity/unused-ignores.mjs.
function extract(lines, profile) {
  const classify = makeLineClassifier(profile)
  const out = []
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? ""
    const kind = classify(raw)
    if (kind === "doc" || kind === "literal") continue
    let body = null
    if (isCommentLine(raw, profile)) body = stripCommentMarker(raw.trim())
    else {
      const m = inlineMarkerAt(raw, profile)
      if (m !== null) body = raw.slice(m.idx + m.marker.length)
    }
    if (body === null) continue
    const head = directiveHead(body)
    if (head === null) continue
    const parsed = parseDirective((head.kind === "next" ? "stop-ai-slop-ignore-next-line" : head.kind === "file" ? "stop-ai-slop-ignore-file" : "stop-ai-slop-ignore-line") + head.tail, layeredKnownRule)
    const ids = parsed === null || !(parsed.valid || parsed.legacyOk) ? new Set() : parsed.ids
    out.push({ lineIdx: i, lineNo: i + 1, kind: head.kind, ids, raw })
  }
  return out
}
function neutralize(lines, directives, profile) {
  const byIdx = new Map(directives.map((d) => [d.lineIdx, d]))
  return lines.map((line, i) => {
    if (!byIdx.has(i)) return line
    if (isCommentLine(line, profile)) return ""
    const m = inlineMarkerAt(line, profile)
    if (m !== null) return line.slice(0, m.idx).trimEnd()
    return ""
  })
}

function generate() {
  const rows = ["# path(hex)\tlines(hex)\tdirectives(line:kind:ids;…)\tneutralized(hex)"]
  const R = "-- a legitimate reason"
  const examples = [
    ["a.ts", `// stop-ai-slop-ignore-next-line vend/step-numbered ${R}\n// Step 1\ncode`],
    ["a.ts", `// stop-ai-slop-ignore-next-line multi-line-comment, vend/step-numbered ${R}\ncode`],
    ["a.ts", `// stop-ai-slop-ignore-next-line vend/step-numbered, multi-line-comment, vend/step-numbered ${R}\ncode`],
    ["a.ts", `// stop-ai-slop-ignore-file vend/step-numbered ${R}\ncode`],
    ["a.ts", `const a = 1 // stop-ai-slop-ignore-line vend/step-numbered ${R}\ncode`],
    ["a.ts", `const a = 1 // stop-ai-slop-ignore-line vend/step-numbered ${R}   \ncode`],
    ["a.ts", `/* stop-ai-slop-ignore-next-line vend/step-numbered ${R} */\ncode`],
    ["a.ts", `// stop-ai-slop-ignore-next-line\n// stop-ai-slop-ignore-next-line bogus\ncode`],
    ["a.ts", `// stop-ai-slop-ignore-next-line vend/step-numbered -- no\ncode`],
    ["a.ts", `// stop-ai-slop-ignore-next-line integrity/empty-catch ${R}\ncode`],
    ["a.ts", `// stop-ai-slop-ignore-next-line ui/anything-goes ${R}\ncode`],
    ["a.ts", `// stop-ai-slop-ignore-next-line arch/forbidden-capability ${R}\ncode`],
    ["a.ts", `// stop-ai-slop-ignore-next-line vend/not-real ${R}\ncode`],
    ["a.ts", `// stop-ai-slop-ignore-next-line a/b, c/d, e/f, g/h ${R}\ncode`],
    ["a.py", `# stop-ai-slop-ignore-next-line vend/step-numbered ${R}\ncode`],
    ["a.py", `x = 1  # stop-ai-slop-ignore-line vend/step-numbered ${R}\ncode`],
    ["a.py", `"""\nstop-ai-slop-ignore-next-line vend/step-numbered ${R}\n"""\ncode`],
    ["a.yaml", "key: |\n  stop-ai-slop-ignore-next-line vend/step-numbered -- reason text\nout: 1"],
    ["a.html", `<!-- stop-ai-slop-ignore-next-line vend/step-numbered ${R} -->\ncode`],
    ["a.sql", `-- stop-ai-slop-ignore-next-line vend/step-numbered ${R}\ncode`],
    ["a.ts", `// stop-ai-slop-ignore-line vend/step-numbered ${R} -- extra dashes\ncode`],
    ["a.ts", `//stop-ai-slop-ignore-next-line vend/step-numbered ${R}\ncode`],
    ["a.ts", `// stop-ai-slop-ignore-next-linex vend/step-numbered ${R}\ncode`],
    ["a.ts", `code\n// stop-ai-slop-ignore-next-line multi-line-comment -- Причина на русском языке\ncode`],
  ]
  for (const [path, text] of examples) {
    const lines = text.split("\n")
    const profile = profileFor(path) ?? PROFILES.legacy
    const directives = extract(lines, profile)
    const summary = directives.map((d) => `${d.lineNo}:${d.kind}:${[...d.ids].join(",") || "_"}`).join(";") || "-"
    rows.push([hex(path), hex(text), summary, hex(neutralize(lines, directives, profile).join("\n"))].join("\t"))
  }
  return rows.join("\n") + "\n"
}
const content = generate()
runGenerator({ name: "gen-unused-ignore-fixtures", target, content })
