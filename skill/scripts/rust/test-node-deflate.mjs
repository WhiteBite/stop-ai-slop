#!/usr/bin/env node
// Differential test for the opt-in Node-derived raw-DEFLATE provider.
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { deflateRawSync } from "node:zlib"

const executable = resolve(process.argv[2] ?? "target/release/examples/deflate_probe")
const fixtures = JSON.parse(readFileSync(new URL("../../../tests/oracle/v2-prose-rhythm.json", import.meta.url), "utf8"))
const corpus = fixtures.cases.map((c) => ({ name: `fixture/${c.name}`, data: Buffer.from(c.compressionInput) }))
let state = 0x935da83
function random() { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return state >>> 0 }
const push = (name, data) => corpus.push({ name, data })
for (const n of [0, 1, 2, 3, 99, 100, 257, 258, 259, 599, 600, 601, 16383, 16384, 16385, 32767, 32768, 32769, 65535, 65536, 100000]) {
  for (let kind = 0; kind < 3; kind++) {
    const buf = Buffer.alloc(n)
    for (let j = 0; j < n; j++) {
      const v = random()
      buf[j] = kind === 0 ? v & 255 : kind === 1 ? 97 + v % 7 : j >= 100 && v % 5 ? buf[j % 100] : v & 255
    }
    push(`bytes/${n}/${kind}`, buf)
  }
}
for (const size of [65535, 65536, 65537, 1048576, 4 * 1024 * 1024]) {
  push(`constant/${size}`, Buffer.alloc(size, 0x61))
  const periodic = Buffer.alloc(size)
  for (let i = 0; i < size; i++) periodic[i] = (i * 73 + Math.floor(i / 4096)) & 255
  push(`periodic/${size}`, periodic)
}
for (let vocabulary = 280; vocabulary <= 390; vocabulary += 2) {
  const words = Array.from({ length: vocabulary }, () => Array.from({ length: 8 }, () => String.fromCharCode(97 + random() % 26)).join(""))
  const text = Array.from({ length: 900 }, () => words[random() % vocabulary]).join(" ")
  push(`prose/${vocabulary}`, Buffer.from(text))
}
for (let i = 0; i < 200; i++) {
  const buf = Buffer.alloc(100 + random() % 35000)
  for (let j = 0; j < buf.length; j++) {
    const v = random()
    buf[j] = i % 3 === 0 ? v & 255 : i % 3 === 1 ? 97 + v % 7 : j >= 100 && v % 5 ? buf[j % 100] : v & 255
  }
  push(`mixed/${i}`, buf)
}
const reference = corpus.map(({ data }) => deflateRawSync(data).length)
const result = spawnSync(executable, [], { input: corpus.map(({ data }) => data.toString("hex")).join("\n") + "\n", encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 120000 })
if (result.error) throw result.error
if (result.status !== 0) throw new Error(`probe exited ${result.status}: ${result.stderr}`)
const output = result.stdout.trim().split("\n")
if (output.length !== corpus.length) throw new Error(`probe returned ${output.length} lengths for ${corpus.length} inputs`)
let below = 0, above = 0
for (let i = 0; i < corpus.length; i++) {
  const actual = Number(output[i])
  if (!/^\d+$/.test(output[i]) || actual !== reference[i]) throw new Error(`${corpus[i].name}: Node ${reference[i]}, native ${output[i]}`)
  const ratio = reference[i] / corpus[i].data.length
  if (corpus[i].name.startsWith("prose/") && ratio >= 0.35 && ratio < 0.36) below++
  if (corpus[i].name.startsWith("prose/") && ratio >= 0.36 && ratio < 0.37) above++
}
if (!below || !above) throw new Error(`corpus lacks threshold coverage: below=${below}, above=${above}`)
console.log(`node-deflate: ${corpus.length} lengths match Node ${process.version} (zlib ${process.versions.zlib}); near threshold ${below} below, ${above} above`)
