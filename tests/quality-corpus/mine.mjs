#!/usr/bin/env node
// Rebuilds candidate corpus entries from this repo's git history via mine -> mined.json.
import { execFileSync, spawnSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { detectCommentSlop } from "../../skill/scripts/src/detect.mjs"
import { profileFor, isCommentLine, commentLines } from "../../skill/scripts/src/profiles.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, "..", "..")
const OUT = join(HERE, "mined.json")
const MAX_BLOB = 200 * 1024
const EXCLUDE = /(^|\/)(tests?|selftest|fixtures?|docs?|detbench|\.github)(\/|$)|detbench-corpus\.json$/i

const git = (args, opts = {}) =>
  execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, ...opts })

const commits = git(["rev-list", "--all"]).trim().split("\n").filter(Boolean)
const blobOwner = new Map() // sha -> {commit, path}
for (const commit of commits) {
  const files = git(["diff-tree", "--no-commit-id", "--name-only", "-r", "--root", commit])
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean)
  for (const path of files) {
    if (EXCLUDE.test(path)) continue
    if (profileFor(path.split(/[\\/]/).pop()) === null) continue
    let sha
    try {
      sha = git(["rev-parse", "-q", "--verify", `${commit}:${path}`]).trim()
    } catch {
      continue
    }
    if (sha && !blobOwner.has(sha)) blobOwner.set(sha, { commit, path })
  }
}
const shas = [...blobOwner.keys()]
const blobs = new Map()
const CHUNK = 400
for (let i = 0; i < shas.length; i += CHUNK) {
  const part = shas.slice(i, i + CHUNK)
  const res = spawnSync("git", ["cat-file", "--batch"], {
    cwd: ROOT,
    input: part.join("\n") + "\n",
    maxBuffer: 1024 * 1024 * 1024,
  })
  if (res.status !== 0) throw new Error("cat-file failed: " + res.stderr)
  const buf = res.stdout
  let pos = 0
  for (const sha of part) {
    const nl = buf.indexOf(10, pos)
    const header = buf.subarray(pos, nl).toString("utf8")
    const m = /^([0-9a-f]{40,64}) blob (\d+)$/.exec(header)
    if (!m) break
    const size = Number(m[2])
    const start = nl + 1
    blobs.set(sha, buf.subarray(start, start + size))
    pos = start + size + 1
  }
}
const findings = []
const clean = []
for (const [sha, owner] of blobOwner) {
  const buf = blobs.get(sha)
  if (buf === undefined || buf.length > MAX_BLOB) continue
  let text
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buf)
  } catch {
    continue
  }
  if (text.includes("�")) continue
  const base = owner.path.split(/[\\/]/).pop()
  const profile = profileFor(base)
  if (profile === null) continue
  const lines = text.split("\n")
  if (lines.length > 400) continue
  const hits = detectCommentSlop(lines, profile, false, null, null)
  const nComments = commentLines(lines, profile).length
  const prov = `git:${owner.commit.slice(0, 10)}:${owner.path}`
  for (const h of hits) {
    findings.push({ file: base, lines, rule: h.rule, lineNo: h.lineNo, hitLines: h.lines, prov })
  }
  if (hits.length === 0 && nComments >= 2) {
    clean.push({ file: base, lines, prov, nComments })
  }
}
writeFileSync(OUT, JSON.stringify({ findings, clean }, null, 1))
const perRule = {}
for (const f of findings) perRule[f.rule] = (perRule[f.rule] ?? 0) + 1
console.log(`blobs=${blobOwner.size} findings=${findings.length} clean=${clean.length}`)
console.log(perRule)
