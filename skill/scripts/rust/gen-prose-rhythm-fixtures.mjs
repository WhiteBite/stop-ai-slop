#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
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
for (const c of cases) {
  c.expected = checkProseText(c.rel, c.text, { rhythm: c.rhythm, protectTerms: c.protectTerms ?? [] })
}
const content = JSON.stringify({ cases }) + "\n"
if (process.argv[2] === "--write") { writeFileSync(target, content); console.log("gen-prose-rhythm-fixtures: wrote fixtures") }
else if (process.argv[2] === "--check") { if (readFileSync(target, "utf8") !== content) { console.error("gen-prose-rhythm-fixtures: out of sync"); process.exitCode = 1 } else console.log("gen-prose-rhythm-fixtures: in sync") }
else { console.error("usage: gen-prose-rhythm-fixtures.mjs --write | --check"); process.exitCode = 2 }
