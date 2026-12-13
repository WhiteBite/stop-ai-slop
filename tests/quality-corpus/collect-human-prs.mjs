#!/usr/bin/env node
// Extracts pre-2022 human-authored PR bodies as a register-matched comparison cohort.
import { writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { compactOperationalText, countBy, ensureSearchBudget, ghJsonAsync, inferLanguage, wordCount } from "./wild-lib.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT_PATH = join(HERE, "human-pr-negatives.json")
const CUTOFF = "2022-01-01"
const REPOS = [
  "expressjs/express",
  "vuejs/vue",
  "pallets/flask",
  "rails/rails",
  "django/django",
  "facebook/react",
  "microsoft/vscode",
  "tensorflow/tensorflow",
  "kubernetes/kubernetes",
  "rust-lang/rust",
  "nodejs/node",
  "angular/angular",
  "elastic/kibana",
  "pandas-dev/pandas",
  "numpy/numpy",
  "scikit-learn/scikit-learn",
  "webpack/webpack",
  "babel/babel",
  "eslint/eslint",
  "jestjs/jest",
  "vercel/next.js",
  "sveltejs/svelte",
]
const PER_REPO_SEARCH = 24
const PER_REPO_KEEP = 2

function cleanPrBody(body) {
  const visible = String(body ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<a href="([^"]+)"[^>]*>(.*?)<\/a>/g, "$2")
  return compactOperationalText(visible, 9000)
}

function labels() {
  return {
    "prose/ai-rhetoric": "clean",
    "prose/chat-artifact": "clean",
    "prose/ai-fingerprint": "clean",
    "prose/diff-anchored-doc": "clean",
    "prose/ai-density": "clean",
    "prose/rhythm-monotony": "clean",
    "prose/pr-slop": "clean",
    "prose/ai-aggregate": "clean",
  }
}

function makeEntry(pr) {
  const lines = cleanPrBody(pr.body)
  const text = lines.join("\n")
  const repo = pr.repository.nameWithOwner
  return {
    kind: "prose",
    file: "PR.md",
    lines,
    labels: labels(),
    lang: inferLanguage(text),
    register: "pr-body",
    prose: { rhythm: true, prBody: true },
    provenance: `github-pre2022:${repo}#${pr.number}:pr-body`,
    humanComparison: {
      sourceUrl: pr.url,
      author: pr.author?.login,
      authorType: pr.author?.type,
      title: pr.title,
      createdAt: pr.createdAt,
      cutoff: CUTOFF,
    },
    note: "Public pull-request body created before 2022; human authorship is inferred from the pre-generative-AI date and non-bot author type.",
    words: wordCount(text),
  }
}

async function searchRepo(repo) {
  const rows = await ghJsonAsync([
    "search", "prs",
    "--repo", repo,
    "--created", `<${CUTOFF}`,
    "--limit", String(PER_REPO_SEARCH),
    "--json", "repository,number,title,url,body,author,createdAt",
  ])
  return rows
}

async function main() {
  await ensureSearchBudget(REPOS.length + 2)
  const entries = []
  const authors = new Set()
  const failures = []
  for (const repo of REPOS) {
    let rows
    try {
      rows = await searchRepo(repo)
    } catch (error) {
      failures.push(`${repo}: ${error.message.split("\n")[0]}`)
      continue
    }
    let keptForRepo = 0
    for (const pr of rows) {
      if (keptForRepo >= PER_REPO_KEEP) break
      if (!pr.author || pr.author.type !== "User" || pr.author.is_bot) continue
      if (authors.has(pr.author.login)) continue
      const entry = makeEntry(pr)
      if (entry.lang !== "en" || entry.words < 70 || entry.words > 520) continue
      if (/^(?:merge pull request|merge branch)\b/i.test(pr.title ?? "")) continue
      delete entry.words
      entries.push(entry)
      authors.add(pr.author.login)
      keptForRepo++
    }
    console.log(`${repo}: kept ${keptForRepo}/${rows.length}`)
    await new Promise((resolve) => setTimeout(resolve, 800))
  }
  entries.sort((a, b) => a.provenance < b.provenance ? -1 : 1)
  const withIds = entries.map((entry, index) => ({ id: `human-pr-${String(index + 1).padStart(3, "0")}`, ...entry }))
  writeFileSync(OUT_PATH, JSON.stringify(withIds, null, 1) + "\n")
  console.log(`human-pr-negatives.json: ${withIds.length} entries`)
  console.log(`repos: ${JSON.stringify(countBy(withIds, (entry) => entry.provenance.split(":")[1].split("#")[0]))}`)
  if (failures.length > 0) console.log(`failures: ${failures.join("; ")}`)
}

await main()
