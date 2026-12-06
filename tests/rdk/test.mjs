#!/usr/bin/env node
import assert from "node:assert/strict"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { checkLlms } from "./check-llms.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url))
const dir = mkdtempSync(join(tmpdir(), "slop-rdk-test-"))
const paths = [".discoverability/project.yml", "package.json", "README.md", "llms.txt", "llms-full.txt"]
try {
  for (const path of paths) { mkdirSync(dirname(join(dir, path)), { recursive: true }); copyFileSync(join(root, path), join(dir, path)) }
  const original = new Map(paths.map((p) => [p, readFileSync(join(dir, p), "utf8")]))
  const replace = (p, from, to) => {
    const text = original.get(p); assert(text.includes(from), `fixture missing ${from}`)
    writeFileSync(join(dir, p), text.replace(from, to))
  }
  const reset = (p) => writeFileSync(join(dir, p), original.get(p))
  assert.deepEqual(checkLlms(dir), [])
  replace("README.md", "# stop-ai-slop", "# stop-ai-slop changed")
  assert.deepEqual(checkLlms(dir), ["llms-full.txt"]); reset("README.md")
  const summary = "Zero-dependency linter that blocks AI-generated comment slop."
  replace(".discoverability/project.yml", summary, "Changed summary.")
  assert.deepEqual(checkLlms(dir).sort(), ["llms-full.txt", "llms.txt"]); reset(".discoverability/project.yml")
  for (const invalid of ["schema_version: 2\n", "schema_version: [\n"]) {
    writeFileSync(join(dir, ".discoverability/project.yml"), invalid)
    assert.throws(() => checkLlms(dir), /invalid RDK config/); reset(".discoverability/project.yml")
  }
  for (const path of ["llms.txt", "llms-full.txt"]) {
    const start = "<!-- rdk:generated:start -->", end = "<!-- rdk:generated:end -->"
    replace(path, start, `${start}\ncorruption`)
    assert.deepEqual(checkLlms(dir), [path]); reset(path)
    replace(path, end, `${end}\nhandwritten change`)
    assert.deepEqual(checkLlms(dir), []); reset(path)
    for (const [from, to] of [[start, ""], [start, `${start}\n${start}`], [end, ""], [end, `${end}\n${end}`]]) {
      replace(path, from, to)
      assert.throws(() => checkLlms(dir), /exactly one ordered pair/); reset(path)
    }
  }
  replace("package.json", '"repo-aeo": "1.0.0"', '"repo-aeo": "^1.0.0"')
  assert.throws(() => checkLlms(dir), /versions differ/); reset("package.json")
  for (const path of paths) assert.equal(readFileSync(join(dir, path), "utf8"), original.get(path), `unexpected source mutation: ${path}`)
  console.log("RDK generated blocks: source drift, output drift, handwritten content, markers and version guard passed")
} finally { rmSync(dir, { recursive: true, force: true }) }
