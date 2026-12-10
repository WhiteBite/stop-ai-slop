#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../..", import.meta.url))
const [downloaded, output] = process.argv.slice(2).map((path) => resolve(path))
if (![4, 5].includes(process.argv.length)) throw new Error("usage: native-release-assemble.mjs <downloaded-artifacts> <new-output-directory> [targets]")
const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version
const allTargets = [
  ["linux-x64", "tar.gz"],
  ["linux-arm64", "tar.gz"],
  ["darwin-x64", "tar.gz"],
  ["darwin-arm64", "tar.gz"],
  ["win32-x64", "zip"],
  ["win32-arm64", "zip"],
]
const requested = process.argv[4]?.split(",").filter(Boolean)
const targets = requested?.length ? allTargets.filter(([target]) => requested.includes(target)) : allTargets
if (targets.length !== (requested?.length ?? allTargets.length)) throw new Error(`unknown target in ${requested?.join(",")}`)
const sha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex")
const run = (command, args) => {
  const result = spawnSync(command, args, { cwd: root, encoding: "utf8", timeout: 60000 })
  assert.ifError(result.error)
  assert.equal(result.status, 0, `${command} ${args.join(" ")}\n${result.stdout ?? ""}\n${result.stderr ?? ""}`)
}
const entries = (path) => readdirSync(path, { withFileTypes: true })
assert.ok(lstatSync(downloaded).isDirectory(), "downloaded artifact path must be a directory")
mkdirSync(output)
const assets = []
for (const [target, extension] of targets) {
  const artifactDir = join(downloaded, `native-${target}`)
  assert.ok(lstatSync(artifactDir).isDirectory(), `missing artifact directory for ${target}`)
  const files = entries(artifactDir).filter((entry) => entry.isFile()).map((entry) => entry.name)
  const asset = `stop-ai-slop-${version}-${target}.${extension}`
  assert.deepEqual(files, [asset], `artifact for ${target} must contain exactly ${asset}`)
  const source = join(artifactDir, asset)
  const destination = join(output, asset)
  copyFileSync(source, destination)

  const unpacked = mkdtempSync(join(tmpdir(), "slop-native-release-asset-"))
  try {
    if (extension === "zip") run("unzip", ["-qq", source, "-d", unpacked])
    else run("tar", ["--force-local", "-xzf", source, "-C", unpacked])
    const roots = entries(unpacked).map((entry) => entry.name)
    assert.deepEqual(roots, [`stop-ai-slop-${target}`], `archive for ${target} has wrong root`)
    run(process.execPath, ["skill/scripts/rust/package-native.mjs", "verify", join(unpacked, `stop-ai-slop-${target}`)])
  } finally {
    rmSync(unpacked, { recursive: true, force: true })
  }
  assets.push([asset, sha256(destination)])
}
writeFileSync(join(output, "SHA256SUMS.txt"), assets.map(([asset, digest]) => `${digest}  ${asset}`).join("\n") + "\n")
console.log(`native release assets: ${assets.length} archives verified, SHA256SUMS.txt written`)
