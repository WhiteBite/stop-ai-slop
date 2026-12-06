#!/usr/bin/env node
// Compare the actual pinned RDK llms.generate patch in an isolated minimal tree.
import { spawnSync } from "node:child_process"
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { loadConfig } from "./node_modules/repo-aeo/src/config.js"

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, "../..")
const cli = join(here, "node_modules/repo-aeo/bin/rdk.js")
const inputs = [".discoverability/project.yml", "package.json", "README.md"]
const outputs = ["llms.txt", "llms-full.txt"]
const start = "<!-- rdk:generated:start -->", end = "<!-- rdk:generated:end -->"
function regular(dir, path) {
  const stat = lstatSync(join(dir, path))
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`${path} must be a regular file`)
  return readFileSync(join(dir, path))
}
function validateMarkers(path, text) {
  const first = text.indexOf(start), last = text.indexOf(end)
  if (first < 0 || last < first + start.length || text.indexOf(start, first + start.length) !== -1 || text.indexOf(end, last + end.length) !== -1) {
    throw new Error(`${path}: expected exactly one ordered pair of RDK markers`)
  }
  return { prefix: text.slice(0, first), suffix: text.slice(last + end.length) }
}
export function checkLlms(sourceRoot) {
  const expectedVersion = JSON.parse(regular(here, "package.json")).devDependencies["repo-aeo"]
  const rootVersion = JSON.parse(regular(sourceRoot, "package.json")).devDependencies?.["repo-aeo"]
  const installedVersion = JSON.parse(regular(here, "node_modules/repo-aeo/package.json")).version
  if (rootVersion !== expectedVersion || installedVersion !== expectedVersion) throw new Error("repo-aeo versions differ; run npm ci --prefix tests/rdk --ignore-scripts")
  const originals = new Map(), markers = new Map()
  for (const path of [...inputs, ...outputs]) originals.set(path, regular(sourceRoot, path))
  for (const path of outputs) markers.set(path, validateMarkers(path, originals.get(path).toString("utf8")))
  const temp = mkdtempSync(join(tmpdir(), "slop-rdk-check-"))
  try {
    for (const path of originals.keys()) {
      const target = join(temp, path); mkdirSync(dirname(target), { recursive: true }); copyFileSync(join(sourceRoot, path), target)
    }
    const config = loadConfig(temp)
    if (config.git.isRepo) throw new Error("RDK temporary directory must not be inside a Git repository")
    const badConfig = config.warnings.filter((warning) => ["config.not_a_mapping", "config.parse_error", "config.schema_version"].includes(warning.code))
    if (badConfig.length) throw new Error(`invalid RDK config: ${badConfig.map((warning) => warning.message).join("; ")}`)
    // Without an explicit issues link RDK can derive one from a Git remote,
    // which this intentionally minimal copy does not carry.
    if (!config.config.links?.issues) throw new Error("RDK issues link must be explicit in config or package.json")
    const result = spawnSync(process.execPath, [cli, "fix", "--apply", "--only", "llms.generate"], { cwd: temp, encoding: "utf8", timeout: 120000, maxBuffer: 4 * 1024 * 1024 })
    if (result.error || result.signal || result.status !== 0) throw new Error(`rdk failed: ${result.error ?? result.signal ?? result.stderr}`)
    const paths = []
    function walk(dir, prefix = "") {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const p = prefix ? `${prefix}/${entry.name}` : entry.name
        if (entry.isDirectory()) walk(join(dir, entry.name), p)
        else if (entry.isFile()) paths.push(p)
        else throw new Error(`rdk created non-regular path: ${p}`)
      }
    }
    walk(temp)
    if (JSON.stringify(paths.sort()) !== JSON.stringify([...originals.keys()].sort())) throw new Error("rdk changed the set of files in its copy")
    for (const path of inputs) if (!regular(temp, path).equals(originals.get(path))) throw new Error(`rdk unexpectedly modified ${path}`)
    const stale = []
    for (const path of outputs) {
      const generated = regular(temp, path)
      const outer = validateMarkers(path, generated.toString("utf8")), before = markers.get(path)
      if (outer.prefix !== before.prefix || outer.suffix !== before.suffix) throw new Error(`rdk modified hand-written content in ${path}`)
      if (!generated.equals(originals.get(path))) stale.push(path)
    }
    return stale
  } finally { rmSync(temp, { recursive: true, force: true }) }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const stale = checkLlms(root)
    if (stale.length) { console.error(`RDK generated blocks out of date: ${stale.join(", ")}; run npm run rdk:llms:write`); process.exitCode = 1 }
    else console.log("RDK 1.0.0 llms generated blocks are in sync")
  } catch (error) { console.error(`RDK check: ${error.message}`); process.exitCode = 2 }
}
