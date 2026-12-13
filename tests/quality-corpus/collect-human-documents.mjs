#!/usr/bin/env node
// Extracts structure-preserving pre-2022 Markdown documents for artifact comparison.
import { writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { fetchText, inferLanguage, makeExcerpt, normalizeLines, wordCount } from "./wild-lib.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT_PATH = join(HERE, "human-document-negatives.json")
const SOURCES = [
  { repo: "expressjs/express", sha: "e1b45ebd050b6f06aa38cda5aaf0c21708b0c71e", tag: "4.17.1", path: "Contributing.md", register: "docs-page" },
  { repo: "expressjs/express", sha: "e1b45ebd050b6f06aa38cda5aaf0c21708b0c71e", tag: "4.17.1", path: "Release-Process.md", register: "docs-page" },
  { repo: "gin-gonic/gin", sha: "6a8b8b6651a228590bbc42145483ff864f4f6e89", tag: "v1.6.3", path: "README.md", register: "readme" },
  { repo: "tokio-rs/tokio", sha: "a66017f04985f5e7b7cb981e370e78a7291a5537", tag: "tokio-1.0.0", path: "README.md", register: "readme" },
  { repo: "tokio-rs/tokio", sha: "a66017f04985f5e7b7cb981e370e78a7291a5537", tag: "tokio-1.0.0", path: "CONTRIBUTING.md", register: "docs-page" },
  { repo: "redis/redis", sha: "25214bd7dc2f4c995d76020e95180eb4e6d51672", tag: "6.0.9", path: "README.md", register: "readme" },
  { repo: "redis/redis", sha: "25214bd7dc2f4c995d76020e95180eb4e6d51672", tag: "6.0.9", path: "TLS.md", register: "docs-page" },
  { repo: "vuejs/vue", sha: "bb253db0b3e17124b6d1fe93fbf2db35470a1347", tag: "v2.6.12", path: ".github/CONTRIBUTING.md", register: "docs-page" },
  { repo: "apache/dubbo", sha: "0be2a1bbbf9168490acecaf1eed1bd16cb8db402", tag: "dubbo-2.7.8", path: "README.md", register: "readme" },
  { repo: "pingcap/tidb", sha: "fcbcc4569fbd7aba9eb92092149f092346b934ec", tag: "v2.1.19", path: "README.md", register: "readme" },
  { repo: "alibaba/fastjson", sha: "d191d464890f15384ea94843161976db536d72ac", tag: "1.2.70", path: "README.md", register: "readme" },
  { repo: "ElemeFE/element", sha: "7f54540b6b9d11d2a854c5f9669b4a307c2fff5e", tag: "v2.15.7", path: "README.md", register: "readme" },
  { repo: "nestjs/nest", sha: "8b9b0dfe7b6eef7491e4146b04d4caf1a7d25030", tag: "v8.0.0", path: "Readme.md", register: "readme" },
  { repo: "opencv/opencv", sha: "dad26339a975b49cfb6c7dbe4bd5276c9dcb36e2", tag: "4.5.5", path: "doc/tutorials/introduction/linux_install/linux_install.markdown", register: "markdown-doc" },
  { repo: "yandex/gixy", sha: "6f68624a7540ee51316651bda656894dc14c9a3e", tag: "v0.1.21", path: "README.md", register: "readme" },
  { repo: "sveltejs/svelte", sha: "e4a3a875f364a1562916625f419fe9501e223d71", tag: "v3.46.2", path: "README.md", register: "readme" },
  { repo: "sveltejs/svelte", sha: "e4a3a875f364a1562916625f419fe9501e223d71", tag: "v3.46.2", path: "site/content/docs/00-introduction.md", register: "docs-page" },
  { repo: "sveltejs/svelte", sha: "e4a3a875f364a1562916625f419fe9501e223d71", tag: "v3.46.2", path: "site/content/tutorial/01-introduction/01-basics/text.md", register: "docs-page" },
  { repo: "sveltejs/svelte", sha: "e4a3a875f364a1562916625f419fe9501e223d71", tag: "v3.46.2", path: "site/content/blog/2016-11-26-frameworks-without-the-framework.md", register: "markdown-doc" },
  { repo: "sveltejs/svelte", sha: "e4a3a875f364a1562916625f419fe9501e223d71", tag: "v3.46.2", path: "site/content/blog/2019-04-20-write-less-code.md", register: "markdown-doc" },
]

function rawUrl(source) {
  const path = source.path.split("/").map(encodeURIComponent).join("/")
  return `https://raw.githubusercontent.com/${source.repo}/${source.sha}/${path}`
}

function labels() {
  return {
    "prose/ai-rhetoric": "clean",
    "prose/chat-artifact": "clean",
    "prose/ai-fingerprint": "clean",
    "prose/diff-anchored-doc": "clean",
    "prose/ai-density": "clean",
    "prose/rhythm-monotony": "clean",
    "prose/ai-aggregate": "clean",
  }
}

async function main() {
  const entries = []
  const failures = []
  for (const source of SOURCES) {
    try {
      const text = await fetchText(rawUrl(source))
      const lines = makeExcerpt(normalizeLines(text), 0, 11000)
      const joined = lines.join("\n")
      const lang = inferLanguage(joined)
      const words = wordCount(joined)
      if (words < 70 || lang === "other") {
        failures.push(`${source.repo}/${source.path}: unusable (${lang}, ${words} words)`)
        continue
      }
      entries.push({
        kind: "prose",
        file: source.path,
        lines,
        labels: labels(),
        lang,
        register: source.register,
        prose: { rhythm: true },
        provenance: `git-pre2022:${source.repo}@${source.sha}:${source.path}`,
        humanComparison: { tag: source.tag, excerptShape: "wild-artifact-head-cap" },
        note: `Structure-preserving excerpt from ${source.tag}; pre-2022 text is treated as human-written by provenance.`,
      })
    } catch (error) {
      failures.push(`${source.repo}/${source.path}: ${error.message.split("\n")[0]}`)
    }
  }
  entries.sort((a, b) => a.provenance < b.provenance ? -1 : 1)
  const withIds = entries.map((entry, index) => ({ id: `human-doc-${String(index + 1).padStart(3, "0")}`, ...entry }))
  writeFileSync(OUT_PATH, JSON.stringify(withIds, null, 1) + "\n")
  console.log(`human-document-negatives.json: ${withIds.length} entries`)
  if (failures.length > 0) console.log(`skipped: ${failures.join("; ")}`)
}

await main()
