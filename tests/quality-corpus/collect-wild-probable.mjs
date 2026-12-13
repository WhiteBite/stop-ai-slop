#!/usr/bin/env node
import { writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { countBy, ensureSearchBudget, fetchText, findArtifacts, ghJsonAsync, inferLanguage, makeExcerpt, mapPool, normalizeLines, proseLineCount, searchEndpoint, wordCount } from "./wild-lib.mjs"
import { checkProseText, collectMaskedProseEntries, computeAggregateProseScore } from "../../skill/scripts/src/layers/prose/checks.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT_PATH = join(HERE, "wild-probable.json")
const TARGET = 22
const QUERIES = [
  { key: "cursorrules", query: "filename:.cursorrules", take: 100 },
  { key: "copilot-instructions", query: "filename:copilot-instructions.md", take: 100 },
  { key: "agents-md", query: "filename:AGENTS.md", take: 100 },
  { key: "claude-md", query: "filename:CLAUDE.md", take: 100 },
]
const STRONG_ARTIFACT = /utm_source=chatgpt\.com|【oaicite|certainly!?\s+here(?:'s| is| are)|(?:generated|written|created|built|drafted)(?:\s+\w+){0,2}\s+(?:by|with|using)\s+(?:chatgpt|openai|claude|github copilot|copilot|cursor|gemini|v0(?:\.dev)?(?![\d.])|bolt|lovable)\b/i

function languageFor(text) {
  return inferLanguage(text)
}

function measure(lines) {
  const text = lines.join("\n")
  const hits = checkProseText("README.md", text, { rhythm: true })
  const aggregate = computeAggregateProseScore(collectMaskedProseEntries(lines, { rhythm: true }).map((entry) => entry.masked))
  return { hits, aggregate, rank: aggregate.score + hits.length * 0.2 }
}

async function readmeCandidate(item) {
  const repo = item.repository.full_name
  const meta = await ghJsonAsync(["api", `repos/${repo}`])
  if (Date.parse(meta.created_at) < Date.parse("2024-01-01T00:00:00Z")) return { skip: "created before 2024" }
  if (meta.private || meta.archived || meta.disabled) return { skip: "not ordinary public active repo" }
  let readme
  try {
    readme = await ghJsonAsync(["api", `repos/${repo}/readme`])
  } catch {
    return { skip: "no readable README" }
  }
  if (!readme.download_url) return { skip: "no README download URL" }
  const text = await fetchText(readme.download_url, 400000)
  const lines = normalizeLines(text)
  if (STRONG_ARTIFACT.test(text) || findArtifacts(lines).some((artifact) => ["chatgpt-share-url", "oaicite", "ai-attribution", "chat-opening-residue"].includes(artifact.type))) return { skip: "artifact-positive evidence present" }
  const excerpt = makeExcerpt(lines, 1, 9000)
  const excerptText = excerpt.join("\n")
  if (wordCount(excerptText) < 120 || proseLineCount(excerpt) < 3) return { skip: "too little prose" }
  const measured = measure(excerpt)
  if (measured.aggregate.score <= 0 && measured.hits.length === 0) return { skip: "no measured slop signal" }
  return { item, repo, meta, readme, excerpt, excerptText, measured }
}

async function pinEntry(candidate) {
  const head = await ghJsonAsync(["api", `repos/${candidate.repo}/commits/${candidate.meta.default_branch}`])
  const path = candidate.readme.path
  const sourceUrl = `https://github.com/${candidate.repo}/blob/${head.sha}/${path.split("/").map(encodeURIComponent).join("/")}`
  const rawUrl = `https://raw.githubusercontent.com/${candidate.repo}/${head.sha}/${path.split("/").map(encodeURIComponent).join("/")}`
  return {
    kind: "prose",
    file: path,
    lines: candidate.excerpt,
    labels: {},
    lang: languageFor(candidate.excerptText),
    register: "readme",
    prose: { rhythm: true },
    provenance: `wild-probable:${candidate.repo}@${head.sha}:${path}`,
    wild: {
      tier: "probable-not-proven",
      confidence: "probable-ai-not-ground-truth",
      sourceUrl,
      rawUrl,
      toolingEvidence: [{ type: candidate.item.queryKey, path: candidate.item.path, url: candidate.item.html_url }],
      repositoryCreatedAt: candidate.meta.created_at,
      repositoryPushedAt: candidate.meta.pushed_at,
      selectionSignals: candidate.measured.aggregate.signals,
      selectionScore: Number(candidate.measured.rank.toFixed(3)),
    },
    note: "Post-2024 public README from a repository with AI-tooling configuration and measured slop markers; provenance is circumstantial, not proof.",
    measured: candidate.measured,
  }
}

async function main() {
  await ensureSearchBudget(QUERIES.length + 1)
  const seen = new Set()
  const candidates = []
  for (const spec of QUERIES) {
    try {
      const result = await ghJsonAsync(["api", searchEndpoint(spec.query, spec.take)])
      for (const item of result.items ?? []) {
        const repo = item.repository.full_name
        if (seen.has(repo)) continue
        seen.add(repo)
        candidates.push({ ...item, queryKey: spec.key })
      }
      console.log(`${spec.key}: ${result.items?.length ?? 0} results`)
    } catch (error) {
      console.log(`${spec.key}: search failed (${error.message.split("\n")[0]})`)
    }
    await new Promise((resolve) => setTimeout(resolve, 7000))
  }
  const skips = {}
  const viable = []
  await mapPool(candidates, async (item) => {
    try {
      const result = await readmeCandidate(item)
      if (result.skip) {
        skips[result.skip] = (skips[result.skip] ?? 0) + 1
        return
      }
      viable.push(result)
    } catch (error) {
      const key = `fetch/API failure: ${error.message.split("\n")[0]}`
      skips[key] = (skips[key] ?? 0) + 1
    }
  }, 8)
  viable.sort((a, b) => b.measured.rank - a.measured.rank || (a.repo < b.repo ? -1 : 1))
  const chosen = viable.slice(0, TARGET)
  const entries = []
  let pinFailures = 0
  await mapPool(chosen, async (candidate) => {
    try {
      entries.push(await pinEntry(candidate))
    } catch {
      pinFailures++
    }
  }, 4)
  entries.sort((a, b) => a.provenance < b.provenance ? -1 : 1)
  const finalEntries = entries.map(({ measured, ...entry }, index) => ({ id: `wild-probable-${String(index + 1).padStart(3, "0")}`, ...entry }))
  writeFileSync(OUT_PATH, JSON.stringify(finalEntries, null, 1) + "\n")
  console.log(`wild-probable.json: ${finalEntries.length} entries`)
  console.log(`languages: ${JSON.stringify(countBy(finalEntries, (entry) => entry.lang))}`)
  console.log(`tooling: ${JSON.stringify(countBy(finalEntries, (entry) => entry.wild.toolingEvidence[0].type))}`)
  console.log(`skips: ${JSON.stringify(skips)}`)
  console.log(`pin failures: ${pinFailures}`)
}

await main()
