#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { deflateRawSync } from "node:zlib"
import { checkProseText } from "../src/layers/prose/checks.mjs"

const target = fileURLToPath(new URL("../../../tests/oracle/v2-prose-rhythm.json", import.meta.url))
const sentence = "Amber birds cross calm water before morning light."
const repetitive = Array(22).fill(sentence).join(" ")
const oneWord = (n) => Array(n).fill("word").join(" ")
const para = Array(28).fill("mountain").join(" ")
const varied = Array.from({ length: 180 }, (_, n) => {
  const x = n * 719 + 37
  return [x % 26, Math.floor(x / 26) % 26, Math.floor(x / 676) % 26, Math.floor(x / 17576) % 26].map((c) => String.fromCharCode(97 + c)).join("")
}).join(" ")
const cases = [
  { name: "under-minimum", rel: "docs/page.md", text: oneWord(149), rhythm: true },
  { name: "at-minimum", rel: "docs/page.md", text: oneWord(150), rhythm: true },
  { name: "repetitive-cadence", rel: "docs/page.md", text: repetitive, rhythm: true },
  { name: "symmetric-paragraphs", rel: "docs/page.md", text: [para, para, para, para, para, para].join("\n\n"), rhythm: true },
  { name: "diverse", rel: "docs/page.md", text: varied, rhythm: true },
  { name: "russian", rel: "docs/page.md", text: Array(24).fill("Птицы летят над полем среди зелёных высоких деревьев.").join(" "), rhythm: true },
  { name: "filtered-frontmatter-code-headings", rel: "docs/page.md", text: `---\ntitle: ${repetitive}\n---\n# ${repetitive}\n| ${repetitive} |\n\`\`\`md\n${repetitive}\n\`\`\`\n${oneWord(149)}`, rhythm: true },
  { name: "protected-terms", rel: "docs/page.md", text: repetitive, rhythm: true, protectTerms: ["Amber"] },
  { name: "suppressed-file", rel: "docs/page.md", text: `<!-- stop-ai-slop-ignore-file prose/rhythm-monotony -->\n${repetitive}`, rhythm: true },
  { name: "inline-ignore-is-not-file-ignore", rel: "docs/page.md", text: `<!-- stop-ai-slop-ignore-line prose/rhythm-monotony -->\n${repetitive}`, rhythm: true },
  { name: "changelog", rel: "CHANGELOG.md", text: repetitive, rhythm: true },
  { name: "disabled", rel: "docs/page.md", text: repetitive, rhythm: false },
]
cases.push(
  { name: "apostrophes-dashes-digits", rel: "notes.txt", text: Array.from({ length: 36 }, (_, i) => `L'été doesn't re-enter tomorrow's gate ${i}.`).join(" "), rhythm: true },
  { name: "mixed-fences", rel: "guide.md", text: `# Heading\n~~~js\n${"hidden ".repeat(160)}\n\`\`\`\n${"stillhidden ".repeat(160)}\n~~~\n${"real ".repeat(160)}`, rhythm: true },
  { name: "late-ignore-does-not-suppress", rel: "guide.md", text: `${"\n".repeat(10)}stop-ai-slop-ignore-file prose/rhythm-monotony\n${"word ".repeat(160)}`, rhythm: true },
  { name: "different-ignore-does-not-suppress", rel: "guide.md", text: `stop-ai-slop-ignore-file prose/ai-rhetoric\n${"word ".repeat(160)}`, rhythm: true },
  { name: "unicode-whitespace", rel: "guide.md", text: `\u00a0${"κόσμος test ".repeat(100)}\u00a0`, rhythm: true },
)

for (const count of [149, 150, 151, 199, 200, 251]) for (const unique of [5, 27, 28, 50, 80]) {
  const dictionary = Array.from({ length: unique }, (_, n) => `word${String.fromCharCode(97 + Math.floor(n / 26))}${String.fromCharCode(97 + n % 26)}`)
  const text = Array.from({ length: count }, (_, n) => dictionary[(n * 7) % unique]).join(" ")
  cases.push({ name: `window-${count}-${unique}`, rel: "docs/matrix.md", text, rhythm: true })
}
for (const lengths of [[8, 8, 8, 8, 8, 8, 8, 8], [5, 8, 6, 9, 7, 11, 6, 10], [4, 4, 4, 4, 4, 4, 4, 4]]) {
  const text = Array.from({ length: 24 }, (_, i) => Array(lengths[i % lengths.length]).fill(`термин${i}`).join(" ") + ".").join(" ")
  cases.push({ name: `sentence-${lengths.join("-")}`, rel: "docs/cadence.md", text, rhythm: true })
}

function proseBody(text, terms) {
  const lines = text.replaceAll("\r\n", "\n").split("\n")
  const body = []
  let frontmatter = lines[0]?.trim() === "---", fence = ""
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i], trimmed = raw.trim()
    if (frontmatter) { if (i > 0 && trimmed === "---") frontmatter = false; continue }
    const mark = /^(`{3,}|~{3,})/.exec(trimmed)
    if (mark) { if (!fence) fence = mark[1][0]; else if (fence === mark[1][0]) fence = ""; continue }
    if (fence || trimmed.startsWith("#") || trimmed.startsWith("|")) continue
    let masked = raw.replace(/`[^`]*`/g, " ").replace(/https?:\/\/\S+/g, " ").replace(/<!--[\s\S]*?-->/g, " ").replace(/«[^»]{1,120}»/g, " ").replace(/"[^"\n]{1,120}"/g, " ")
    for (const term of terms) if (term) masked = masked.split(term).join(" ")
    body.push(masked)
  }
  return body.join("\n").trim()
}
for (const c of cases) {
  c.compressionInput = proseBody(c.text, c.protectTerms ?? [])
  c.compressedLength = deflateRawSync(Buffer.from(c.compressionInput, "utf8")).length
  c.expected = checkProseText(c.rel, c.text, { rhythm: c.rhythm, protectTerms: c.protectTerms ?? [] })
}
const content = JSON.stringify({ cases }) + "\n"
if (process.argv[2] === "--write") { writeFileSync(target, content); console.log("gen-prose-rhythm-fixtures: wrote fixtures") }
else if (process.argv[2] === "--check") { if (readFileSync(target, "utf8") !== content) { console.error("gen-prose-rhythm-fixtures: out of sync"); process.exitCode = 1 } else console.log("gen-prose-rhythm-fixtures: in sync") }
else { console.error("usage: gen-prose-rhythm-fixtures.mjs --write | --check"); process.exitCode = 2 }
