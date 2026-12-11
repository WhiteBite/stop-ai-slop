#!/usr/bin/env node
// Extracts pinned pre-2022 human prose excerpts into prose-negatives.json.
import { writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const HERE = dirname(fileURLToPath(import.meta.url))
const SOURCES = [
  { repo: "pallets/flask", sha: "93dd1709d05a1cf0e886df6223377bdab3b077fb", tag: "1.1.2", path: "docs/api.rst", register: "docs" },
  { repo: "expressjs/express", sha: "e1b45ebd050b6f06aa38cda5aaf0c21708b0c71e", tag: "4.17.1", path: "Contributing.md", register: "docs" },
  { repo: "expressjs/express", sha: "e1b45ebd050b6f06aa38cda5aaf0c21708b0c71e", tag: "4.17.1", path: "Release-Process.md", register: "docs" },
  { repo: "pallets/flask", sha: "93dd1709d05a1cf0e886df6223377bdab3b077fb", tag: "1.1.2", path: "docs/quickstart.rst", register: "docs" },
  { repo: "pallets/flask", sha: "93dd1709d05a1cf0e886df6223377bdab3b077fb", tag: "1.1.2", path: "docs/config.rst", register: "docs" },
  { repo: "pallets/flask", sha: "93dd1709d05a1cf0e886df6223377bdab3b077fb", tag: "1.1.2", path: "docs/testing.rst", register: "docs" },
  { repo: "gin-gonic/gin", sha: "6a8b8b6651a228590bbc42145483ff864f4f6e89", tag: "v1.6.3", path: "README.md", register: "readme" },
  { repo: "tokio-rs/tokio", sha: "a66017f04985f5e7b7cb981e370e78a7291a5537", tag: "tokio-1.0.0", path: "README.md", register: "readme" },
  { repo: "tokio-rs/tokio", sha: "a66017f04985f5e7b7cb981e370e78a7291a5537", tag: "tokio-1.0.0", path: "CONTRIBUTING.md", register: "docs" },
  { repo: "redis/redis", sha: "25214bd7dc2f4c995d76020e95180eb4e6d51672", tag: "6.0.9", path: "README.md", register: "readme" },
  { repo: "redis/redis", sha: "25214bd7dc2f4c995d76020e95180eb4e6d51672", tag: "6.0.9", path: "TLS.md", register: "docs" },
  { repo: "vuejs/vue", sha: "bb253db0b3e17124b6d1fe93fbf2db35470a1347", tag: "v2.6.12", path: ".github/CONTRIBUTING.md", register: "docs" },
]
const COMMIT_REPOS = [...new Map(SOURCES.map((s) => [s.repo, s])).values()]
const WORD_RE = /[\p{L}\p{N}]+/gu

function words(text) {
  return text.match(WORD_RE) ?? []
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
    if (inFence) {
      kept.push("")
      continue
    }
    if (/^(?:\s{4,}|\t)\S/.test(line) || /^\.\.\s+/.test(trimmed) || /^::\s*$/.test(trimmed)) {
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

function chunksFrom(text, wanted) {
  const paras = proseParagraphs(text)
  const chunks = []
  let current = []
  let count = 0
  for (const para of paras) {
    const n = words(para).length
    if (n > 260) continue
    current.push(para)
    count += n
    if (count >= 170) {
      chunks.push(current.join("\n\n"))
      current = []
      count = 0
      if (chunks.length === wanted) break
    }
  }
  return chunks
}

async function fetchText(url) {
  const res = await fetch(url, { headers: { "user-agent": "stop-ai-slop-corpus-builder" } })
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
  return res.text()
}

function docLabels() {
  return {
    "prose/ai-rhetoric": "clean",
    "prose/chat-artifact": "clean",
    "prose/ai-fingerprint": "clean",
    "prose/diff-anchored-doc": "clean",
    "prose/rhythm-monotony": "clean",
  }
}

function commitLabels() {
  return {
    "prose/pr-slop": "clean",
    "prose/ai-rhetoric": "clean",
    "prose/chat-artifact": "clean",
    "prose/ai-fingerprint": "clean",
    "prose/diff-anchored-doc": "clean",
  }
}

async function docEntries() {
  const pools = []
  for (const source of SOURCES) {
    const raw = await fetchText(`https://raw.githubusercontent.com/${source.repo}/${source.sha}/${source.path}`)
    const chunks = chunksFrom(raw, 8)
    if (chunks.length === 0) throw new Error(`${source.repo}/${source.path}: no usable chunks`)
    pools.push(chunks.map((text) => ({ source, text })))
  }
  const picked = []
  for (let round = 0; picked.length < 48 && round < 8; round++) {
    for (const pool of pools) {
      if (pool[round] && picked.length < 48) picked.push(pool[round])
    }
  }
  if (picked.length < 48) throw new Error(`only ${picked.length} usable document chunks`)
  return picked.map(({ source, text }, index) => ({
    id: `prose-neg-doc-${String(index + 1).padStart(3, "0")}`,
    kind: "prose",
    file: source.path,
    lines: text.split("\n"),
    labels: docLabels(),
    lang: "en",
    register: source.register,
    prose: { rhythm: true },
    provenance: `git-pre2022:${source.repo}@${source.sha}:${source.path}`,
    note: `Excerpt from ${source.tag}; pre-2022 text is treated as human-written by provenance.`,
  }))
}

function usableCommitMessage(message) {
  const subject = message.split("\n", 1)[0] ?? ""
  if (subject.length < 18 || /^(?:merge|revert|release|bump)\b/i.test(subject)) return false
  if (/\b(?:typo|whitespace|formatting)\b/i.test(subject)) return false
  return true
}

async function commitEntries() {
  const perRepo = []
  for (const source of COMMIT_REPOS) {
    const url = `https://api.github.com/repos/${source.repo}/commits?sha=${source.sha}&per_page=40`
    const rows = JSON.parse(await fetchText(url))
    const picked = []
    for (const row of rows) {
      const message = row.commit?.message ?? ""
      const date = row.commit?.author?.date ?? ""
      if (date >= "2022-01-01" || !usableCommitMessage(message)) continue
      picked.push({ sha: row.sha, message: message.trimEnd(), date })
      if (picked.length === 3) break
    }
    perRepo.push({ source, picked })
  }
  const out = []
  for (let round = 0; out.length < 16 && round < 3; round++) {
    for (const { source, picked } of perRepo) {
      const commit = picked[round]
      if (!commit || out.length >= 16) continue
      out.push({
        id: `prose-neg-commit-${String(out.length + 1).padStart(3, "0")}`,
        kind: "prose",
        file: "commit-message.txt",
        lines: commit.message.split("\n"),
        labels: commitLabels(),
        lang: "en",
        register: "commit",
        prose: { commitMsg: true, rhythm: false },
        provenance: `git-pre2022:${source.repo}@${commit.sha}:commit-message`,
        note: `Commit message from ${commit.date.slice(0, 10)}; pre-2022 text is treated as human-written by provenance.`,
      })
    }
  }
  if (out.length < 16) throw new Error(`only ${out.length} usable commit messages`)
  return out
}

const entries = [...await docEntries(), ...await commitEntries()]
writeFileSync(join(HERE, "prose-negatives.json"), JSON.stringify(entries, null, 1) + "\n")
console.log(`prose-negatives.json: ${entries.length} entries`)
