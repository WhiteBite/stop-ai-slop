import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..")

let cachedVersion = null

export function packageVersion(root = ROOT) {
  if (root === ROOT && cachedVersion !== null) return cachedVersion
  let version
  try {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
    if (root === ROOT && pkg.name !== "stop-ai-slop") throw Object.assign(new Error("not the scanner package"), { code: "ENOENT" })
    version = pkg.version
  } catch (error) {
    if (root !== ROOT || error?.code !== "ENOENT") throw error
    const skillRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..")
    const bundled = JSON.parse(readFileSync(join(skillRoot, "version.json"), "utf8"))
    if (bundled.name !== "stop-ai-slop" || typeof bundled.version !== "string" || bundled.version === "") throw new Error("invalid bundled skill version")
    version = bundled.version
  }
  if (root === ROOT) cachedVersion = version
  return version
}

function readText(root, relPath) {
  const path = join(root, relPath)
  return existsSync(path) ? readFileSync(path, "utf8") : null
}

function pluginSurface(root, version) {
  const name = "version-sync-plugin: plugin.json version == package.json"
  const relPath = ".claude-plugin/plugin.json"
  const raw = readText(root, relPath)
  if (raw === null) return { name, relPath, expected: version, actual: "missing", ok: false }
  let actual = null
  try {
    actual = JSON.parse(raw).version ?? "no version"
  } catch (error) {
    return { name, relPath, expected: version, actual: `invalid: ${String(error.message ?? error)}`, ok: false }
  }
  return { name, relPath, expected: version, actual, ok: actual === version }
}

function schemaSurface(root, version) {
  const name = "version-sync-schema: schema $id содержит /v<version>/ из package.json"
  const relPath = "schema/stop-ai-slop.schema.json"
  const expected = `v${version}`
  const raw = readText(root, relPath)
  if (raw === null) return { name, relPath, expected, actual: "missing", ok: false }
  let id = null
  try {
    id = JSON.parse(raw).$id ?? null
  } catch (error) {
    return { name, relPath, expected, actual: `invalid: ${String(error.message ?? error)}`, ok: false }
  }
  if (typeof id !== "string") return { name, relPath, expected, actual: "no $id", ok: false }
  const tag = /\/v(\d+\.\d+\.\d+)\//.exec(id)
  const actual = tag !== null ? `v${tag[1]}` : "no /vX.Y.Z/ tag"
  return { name, relPath, expected, actual, ok: id.includes(`/v${version}/`) }
}

function changelogSurface(root, version) {
  const name = "version-sync-changelog: CHANGELOG.md содержит секцию ## <version> из package.json"
  const relPath = "CHANGELOG.md"
  const expected = `## ${version}`
  const raw = readText(root, relPath)
  if (raw === null) return { name, relPath, expected, actual: "missing", ok: false }
  const headings = raw.split(/\r?\n/).filter((line) => line.startsWith("## "))
  const ok = headings.some((line) => line.trim() === expected)
  const released = headings.find((line) => line.trim() !== "## Unreleased")
  const actual = released !== undefined ? released.trim() : "no version heading"
  return { name, relPath, expected, actual, ok }
}

function citationSurface(root, version) {
  const name = "version-sync-citation: CITATION.cff version == package.json"
  const relPath = "CITATION.cff"
  const raw = readText(root, relPath)
  if (raw === null) return { name, relPath, expected: version, actual: "missing", ok: false }
  const m = /^version:\s*["']?(\d+\.\d+\.\d+)["']?\s*$/m.exec(raw)
  const actual = m !== null ? m[1] : "no version: line"
  return { name, relPath, expected: version, actual, ok: actual === version }
}

function jsonldSurface(root, version) {
  const name = "version-sync-jsonld: docs/jsonld.jsonld softwareVersion == package.json"
  const relPath = "docs/jsonld.jsonld"
  const raw = readText(root, relPath)
  if (raw === null) return { name, relPath, expected: version, actual: "missing", ok: false }
  let actual = null
  try {
    actual = JSON.parse(raw).softwareVersion ?? "no softwareVersion"
  } catch (error) {
    return { name, relPath, expected: version, actual: `invalid: ${String(error.message ?? error)}`, ok: false }
  }
  return { name, relPath, expected: version, actual, ok: actual === version }
}

function modelineSurface(root, version, relPath) {
  const name = `version-sync-modeline: ${relPath} schema modeline tag == v${version}`
  const expected = `v${version}`
  const raw = readText(root, relPath)
  if (raw === null) return { name, relPath, expected, actual: "missing", ok: false }
  const m = /\/v(\d+\.\d+\.\d+)\/schema\/stop-ai-slop\.schema\.json/.exec(raw)
  const actual = m !== null ? `v${m[1]}` : "no schema modeline tag"
  return { name, relPath, expected, actual, ok: actual === expected }
}

function revSurface(root, version, relPath) {
  const name = `version-sync-precommit: ${relPath} pre-commit rev == v${version}`
  const expected = `v${version}`
  const raw = readText(root, relPath)
  if (raw === null) return { name, relPath, expected, actual: "missing", ok: false }
  const m = /^\s*rev:\s*v(\d+\.\d+\.\d+)\s*$/m.exec(raw)
  const actual = m !== null ? `v${m[1]}` : "no pre-commit rev"
  return { name, relPath, expected, actual, ok: actual === expected }
}

function cargoSurface(root, version) {
  const name = "version-sync-cargo: Cargo.toml [workspace.package] version == package.json"
  const relPath = "Cargo.toml"
  const raw = readText(root, relPath)
  if (raw === null) return { name, relPath, expected: version, actual: "missing", ok: false }
  const section = /\[workspace\.package\]([\s\S]*?)(?=\n\[|$)/.exec(raw)
  const m = section !== null ? /version\s*=\s*"([^"]+)"/.exec(section[1]) : null
  const actual = m !== null ? m[1] : "no workspace version"
  return { name, relPath, expected: version, actual, ok: actual === version }
}

function formulaSurface(root, version) {
  const name = "version-sync-formula: Formula/stop-ai-slop.rb url version == package.json"
  const relPath = "Formula/stop-ai-slop.rb"
  const raw = readText(root, relPath)
  if (raw === null) return { name, relPath, expected: version, actual: "missing", ok: false }
  const m = /stop-ai-slop-(\d+\.\d+\.\d+)\.tgz/.exec(raw)
  const actual = m !== null ? m[1] : "no tarball version"
  return { name, relPath, expected: version, actual, ok: actual === version }
}

export function versionSurfaces(root = ROOT) {
  const version = packageVersion(root)
  return [
    pluginSurface(root, version),
    cargoSurface(root, version),
    formulaSurface(root, version),
    schemaSurface(root, version),
    changelogSurface(root, version),
    citationSurface(root, version),
    jsonldSurface(root, version),
    modelineSurface(root, version, "README.md"),
    modelineSurface(root, version, "README.ru.md"),
    revSurface(root, version, "README.md"),
    revSurface(root, version, "README.ru.md"),
  ]
}
