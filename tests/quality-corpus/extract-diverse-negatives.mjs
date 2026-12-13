#!/usr/bin/env node
// Extracts pinned pre-2022 negatives across international English, Russian and non-manual registers.
import { writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT_PATH = join(HERE, "prose-negative-diverse.json")
const WORD_RE = /[\p{L}\p{N}]+/gu
const MD_SOURCES = [
  { repo: "apache/dubbo", sha: "0be2a1bbbf9168490acecaf1eed1bd16cb8db402", tag: "dubbo-2.7.8", path: "README.md", register: "international-docs", chunks: 3 },
  { repo: "pingcap/tidb", sha: "fcbcc4569fbd7aba9eb92092149f092346b934ec", tag: "v2.1.19", path: "README.md", register: "international-docs", chunks: 2 },
  { repo: "alibaba/fastjson", sha: "d191d464890f15384ea94843161976db536d72ac", tag: "1.2.70", path: "README.md", register: "international-docs", chunks: 2 },
  { repo: "ElemeFE/element", sha: "7f54540b6b9d11d2a854c5f9669b4a307c2fff5e", tag: "v2.15.7", path: "README.md", register: "international-docs", chunks: 3 },
  { repo: "nestjs/nest", sha: "8b9b0dfe7b6eef7491e4146b04d4caf1a7d25030", tag: "v8.0.0", path: "Readme.md", register: "international-docs", chunks: 2 },
  { repo: "opencv/opencv", sha: "dad26339a975b49cfb6c7dbe4bd5276c9dcb36e2", tag: "4.5.5", path: "doc/tutorials/introduction/linux_install/linux_install.markdown", register: "international-docs", chunks: 3 },
  { repo: "yandex/gixy", sha: "6f68624a7540ee51316651bda656894dc14c9a3e", tag: "v0.1.21", path: "README.md", register: "international-docs", chunks: 2 },
  { repo: "sveltejs/svelte", sha: "e4a3a875f364a1562916625f419fe9501e223d71", tag: "v3.46.2", path: "README.md", register: "marketing", chunks: 2 },
  { repo: "sveltejs/svelte", sha: "e4a3a875f364a1562916625f419fe9501e223d71", tag: "v3.46.2", path: "site/content/docs/00-introduction.md", register: "marketing", chunks: 2 },
  { repo: "sveltejs/svelte", sha: "e4a3a875f364a1562916625f419fe9501e223d71", tag: "v3.46.2", path: "site/content/tutorial/01-introduction/01-basics/text.md", register: "conversational-docs", chunks: 2 },
  { repo: "sveltejs/svelte", sha: "e4a3a875f364a1562916625f419fe9501e223d71", tag: "v3.46.2", path: "site/content/blog/2016-11-26-frameworks-without-the-framework.md", register: "marketing", chunks: 3 },
  { repo: "sveltejs/svelte", sha: "e4a3a875f364a1562916625f419fe9501e223d71", tag: "v3.46.2", path: "site/content/blog/2019-04-20-write-less-code.md", register: "marketing", chunks: 3 },
]
const RU_ARTICLES = ["Git", "Linux", "Python", "PostgreSQL", "Docker"]

function words(text) {
  return text.match(WORD_RE) ?? []
}

async function fetchText(url, tries = 3) {
  let lastError
  for (let attempt = 0; attempt < tries; attempt++) {
    try {
      const res = await fetch(url, { headers: { "user-agent": "stop-ai-slop-corpus-builder" }, signal: AbortSignal.timeout(20000) })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return await res.text()
    } catch (error) {
      lastError = error
      await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)))
    }
  }
  throw new Error(`${url}: ${lastError?.message ?? lastError}`)
}

function proseParagraphs(text) {
  const lines = text.replaceAll("\r\n", "\n").split("\n")
  const kept = []
  let inFence = false
  for (const line of lines) {
    const trimmed = line.trim()
    if (/^(?:```|~~~)/.test(trimmed)) {
      inFence = !inFence
      kept.push("")
      continue
    }
    if (inFence || /^(?:\s{4,}|\t)\S/.test(line) || /^\.\.\s+/.test(trimmed) || /^::\s*$/.test(trimmed)) {
      kept.push("")
      continue
    }
    kept.push(line)
  }
  return kept
    .join("\n")
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => {
      const plain = p.replace(/!?\[[^\]\n]*\]\([^)\n]*\)/g, "link").replace(/\[[^\]\n]+\]/g, "link")
      if (words(plain).length < 12) return false
      if (/^(?:[#>]|\S+\s*\n\s*[=-~`^]{3,}\s*$)/.test(p)) return false
      if (/^\s*(?:\.\.|\||\+|---+|===+)/.test(p)) return false
      if (p.split("\n").every((line) => /^\s*(?:[-*+]|\d+[.)])\s+/.test(line))) return false
      if (/^!\[/.test(p) || /^\[[^\]\n]+-image\]/m.test(p)) return false
      if ((plain.match(/[{}<>\\[\]()`=]/g) ?? []).length > words(plain).length * 0.28) return false
      return /[A-Za-z]/.test(plain)
    })
}

function chunksFromParagraphs(paras, wanted, minWords = 120) {
  const chunks = []
  let current = []
  let count = 0
  for (const para of paras) {
    const n = words(para).length
    if (n > 280) continue
    current.push(para)
    count += n
    if (count >= minWords) {
      chunks.push(current.join("\n\n"))
      current = []
      count = 0
      if (chunks.length === wanted) break
    }
  }
  if (chunks.length < wanted && count >= 80) chunks.push(current.join("\n\n"))
  return chunks
}

function markdownChunks(text, wanted) {
  return chunksFromParagraphs(proseParagraphs(text), wanted, 150)
}

function labels(lang, rhythm = true) {
  const out = {
    "prose/ai-rhetoric": "clean",
    "prose/chat-artifact": "clean",
    "prose/ai-fingerprint": "clean",
    "prose/diff-anchored-doc": "clean",
    "prose/ai-density": "clean",
    "prose/ai-aggregate": "clean",
  }
  if (rhythm) out["prose/rhythm-monotony"] = "clean"
  if (lang === "ru") out["prose/noun-chain"] = "clean"
  return out
}

function makeEntry(id, source, text, lang, register, provenance, note) {
  return {
    id,
    kind: "prose",
    file: source.path ?? "github-issue.md",
    lines: text.split("\n"),
    labels: labels(lang),
    lang,
    register,
    prose: { rhythm: true },
    provenance,
    note,
  }
}

async function markdownEntries() {
  const out = []
  for (const source of MD_SOURCES) {
    const raw = await fetchText(`https://raw.githubusercontent.com/${source.repo}/${source.sha}/${source.path}`)
    const chunks = markdownChunks(raw, source.chunks)
    for (const text of chunks) {
      out.push(makeEntry(
        `prose-neg-diverse-${String(out.length + 1).padStart(3, "0")}`,
        source,
        text,
        "en",
        source.register,
        `git-pre2022:${source.repo}@${source.sha}:${source.path}`,
        `Excerpt from ${source.tag}; international/marketing register addition, pre-2022 text treated as human-written by provenance.`,
      ))
    }
  }
  return out
}

function decodeHtml(text) {
  const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " }
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (all, entity) => {
    if (entity[0] === "#") {
      const hex = entity[1]?.toLowerCase() === "x"
      return String.fromCodePoint(Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10))
    }
    return named[entity.toLowerCase()] ?? all
  })
}

function htmlParagraphs(html) {
  const clean = html
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<table[\s\S]*?<\/table>/gi, " ")
    .replace(/<sup[\s\S]*?<\/sup>/gi, " ")
  const paras = []
  for (const match of clean.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)) {
    const text = decodeHtml(match[1].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim()
    const letters = text.match(/[А-Яа-яЁё]/g) ?? []
    if (words(text).length >= 35 && letters.length >= 40) paras.push(text)
  }
  return paras
}

function wikiUrl(params) {
  return `https://ru.wikipedia.org/w/api.php?${String(new URLSearchParams(params)).replaceAll("+", "%20")}`
}

async function russianEntries(startIndex) {
  const out = []
  for (const title of RU_ARTICLES) {
    const revisionUrl = wikiUrl({ action: "query", format: "json", prop: "revisions", titles: title, rvprop: "ids|timestamp", rvlimit: "1", rvstart: "2021-12-31T23:59:59Z", rvdir: "older" })
    const revisionData = JSON.parse(await fetchText(revisionUrl))
    const page = Object.values(revisionData.query.pages)[0]
    const revision = page.revisions?.[0]
    if (!revision) continue
    const htmlUrl = `https://ru.wikipedia.org/api/rest_v1/page/html/${encodeURIComponent(title)}/${revision.revid}`
    const html = await fetchText(htmlUrl)
    const chunks = chunksFromParagraphs(htmlParagraphs(html), 2, 130)
    for (const text of chunks) {
      out.push({
        id: `prose-neg-diverse-${String(startIndex + out.length + 1).padStart(3, "0")}`,
        kind: "prose",
        file: "russian-encyclopedia.md",
        lines: text.split("\n"),
        labels: labels("ru"),
        lang: "ru",
        register: "russian-reference",
        prose: { rhythm: true },
        provenance: `wikimedia-pre2022:ru.wikipedia.org@${revision.revid}:${title}`,
        note: `Russian Wikipedia revision ${revision.revid} from ${revision.timestamp.slice(0, 10)}; open pre-2022 human reference prose.`,
      })
    }
  }
  return out
}

function usableIssueText(text) {
  if (!text) return false
  const count = words(text).length
  if (count < 60 || count > 500) return false
  if (/```|\btraceback\b|\bstack trace\b/i.test(text)) return false
  const symbols = text.match(/[{}<>\\[\]()`=]/g) ?? []
  return symbols.length <= count * 0.22
}

async function issueEntries(startIndex) {
  const issues = [
    { repo: "expressjs/express", number: 2844, date: "2016-01-10" },
    { repo: "expressjs/express", number: 3367, date: "2017-07-17" },
    { repo: "expressjs/express", number: 2755, date: "2015-09-12" },
    { repo: "vuejs/vue", number: 11666, date: "2020-09-16" },
    { repo: "vuejs/vue", number: 5117, date: "2017-03-07" },
    { repo: "pallets/flask", number: 1102, date: "2014-07-04" },
    { repo: "rails/rails", number: 20133, date: "2015-05-13" },
  ]
  const out = []
  for (const issue of issues) {
    const data = JSON.parse(await fetchText(`https://api.github.com/repos/${issue.repo}/issues/${issue.number}`))
    const text = data.body?.trim()
    if (!usableIssueText(text)) continue
    out.push({
      id: `prose-neg-diverse-${String(startIndex + out.length + 1).padStart(3, "0")}`,
      kind: "prose",
      file: "github-issue.md",
      lines: text.split("\n"),
      labels: labels("en"),
      lang: "en",
      register: "conversational-issue",
      prose: { rhythm: true },
      provenance: `github-pre2022:${issue.repo}#${issue.number}:issue-body`,
      note: `GitHub issue body from ${issue.date}; conversational human register, created before 2022.`,
    })
  }
  return out
}

const markdown = await markdownEntries()
const russian = await russianEntries(markdown.length)
const issues = await issueEntries(markdown.length + russian.length)
const entries = [...markdown, ...russian, ...issues]
writeFileSync(OUT_PATH, JSON.stringify(entries, null, 1) + "\n")
console.log(`prose-negative-diverse.json: ${entries.length} entries`)
for (const register of [...new Set(entries.map((en) => en.register))]) console.log(`${register}: ${entries.filter((en) => en.register === register).length}`)
