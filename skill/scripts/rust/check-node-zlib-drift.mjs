#!/usr/bin/env node
// Drift means "review required", not "vulnerable"; same-major line is actionable.
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..")
const manifest = JSON.parse(readFileSync(join(root, "crates/slop-prose/vendor/node-zlib/manifest.json"), "utf8"))

async function json(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(30000) })
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
  return res.json()
}

const dist = await json("https://nodejs.org/dist/index.json")
const pinMajor = manifest.tag.match(/^v(\d+)/)?.[1]
const sameLine = dist.find((entry) => entry.version.startsWith(`v${pinMajor}.`))
const latestLts = dist.find((entry) => entry.lts !== false)
if (!sameLine) throw new Error(`no Node v${pinMajor} release found in nodejs.org/dist/index.json`)
const ref = sameLine.version.startsWith("v") ? sameLine.version : `v${sameLine.version}`
const ltsRef = latestLts ? (latestLts.version.startsWith("v") ? latestLts.version : `v${latestLts.version}`) : ref
console.log(`pinned: ${manifest.tag} (${manifest.commit.slice(0, 12)}); same-line latest: ${ref}; latest LTS: ${ltsRef}`)

let drifted = 0
let checked = 0
for (const [file, expected] of Object.entries(manifest.files)) {
  if (file === "CHROMIUM-LICENSE") continue
  checked++
  const url = `https://raw.githubusercontent.com/nodejs/node/${ref}/deps/zlib/${file}`
  const res = await fetch(url, { signal: AbortSignal.timeout(30000) })
  if (res.status === 404) { console.log(`MISSING upstream: ${file}`); drifted++; continue }
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
  const digest = createHash("sha256").update(Buffer.from(await res.arrayBuffer())).digest("hex")
  if (digest !== expected) { console.log(`DRIFT: ${file}`); drifted++ }
}
if (drifted > 0) {
  console.error(`node-zlib drift probe: ${drifted} file(s) differ from ${ref}; schedule the vendor review in docs/NATIVE_RHYTHM_POLICY.md`)
  process.exit(1)
}
console.log(`node-zlib drift probe: all ${checked} files match ${ref}`)
