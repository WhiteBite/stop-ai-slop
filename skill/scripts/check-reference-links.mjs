#!/usr/bin/env node
// Check source labels against direct GitHub repository URLs; this does not fetch or verify claims.
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

export function mismatchedReferenceLinks(text) {
  const failures = []
  const references = /\[(`?[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+`?)\]\(([^\s)]+)\)/g
  for (const match of text.matchAll(references)) {
    const label = match[1].replaceAll("`", "")
    let valid = false
    try {
      const url = new URL(match[2])
      const parts = url.pathname.split("/").filter(Boolean)
      valid = url.protocol === "https:" && url.hostname === "github.com" && !url.username && !url.password && parts.length >= 2 && parts.slice(0, 2).join("/").toLowerCase() === label.toLowerCase()
    } catch { /* invalid URLs fail closed */ }
    if (!valid) failures.push({ label, url: match[2], line: text.slice(0, match.index).split("\n").length })
  }
  return failures
}

const invoked = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invoked) {
  const roadmap = fileURLToPath(new URL("../../docs/ROADMAP.md", import.meta.url))
  const failures = mismatchedReferenceLinks(readFileSync(roadmap, "utf8"))
  for (const item of failures) console.error(`reference link mismatch at docs/ROADMAP.md:${item.line}: ${item.label} -> ${item.url}`)
  if (failures.length) process.exitCode = 1
  else console.log("reference links: GitHub labels and URL paths match (offline; no availability or claim verification)")
}
