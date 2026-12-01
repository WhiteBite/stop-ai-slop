#!/usr/bin/env node
// Verify the opt-in vendored Node zlib subset without accessing the network.
import { createHash } from "node:crypto"
import { readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
const root = process.argv[2] === undefined ? fileURLToPath(new URL("../../../crates/slop-prose/vendor/node-zlib/", import.meta.url)) : resolve(process.argv[2])
const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"))
if (manifest.source !== "nodejs/node" || manifest.tag !== "v22.22.3" || manifest.commit !== "fdfa0ff0dbaf0fbf4d7d6d89a2ab807f3177fa5c") throw new Error("unexpected Node source pin")
function walk(dir, prefix = "") {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return walk(join(dir, e.name), `${prefix}${e.name}/`)
    if (!e.isFile()) throw new Error(`unexpected non-file ${prefix}${e.name}`)
    return [`${prefix}${e.name}`]
  })
}
const files = walk(root).filter((p) => p !== "manifest.json" && p !== "PROVENANCE.md").sort()
const expected = Object.keys(manifest.files).sort()
if (JSON.stringify(files) !== JSON.stringify(expected)) throw new Error("Node zlib source file list differs from manifest")
for (const file of files) {
  const digest = createHash("sha256").update(readFileSync(join(root, file))).digest("hex")
  if (digest !== manifest.files[file]) throw new Error(`Node zlib source hash mismatch: ${file}`)
}
console.log(`node-zlib: ${files.length} source and license hashes match the recorded pin`)
