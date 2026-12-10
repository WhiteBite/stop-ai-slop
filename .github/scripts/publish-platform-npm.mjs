#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { copyFileSync, mkdirSync, readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../..", import.meta.url))
const TARGETS = new Map([
  ["linux-x64", "tar.gz"],
  ["linux-arm64", "tar.gz"],
  ["darwin-x64", "tar.gz"],
  ["darwin-arm64", "tar.gz"],
  ["win32-x64", "zip"],
  ["win32-arm64", "zip"],
])
function spawnNpm(args, options) {
  if (process.platform === "win32") return spawnSync("cmd.exe", ["/d", "/s", "/c", "npm.cmd", ...args], options)
  return spawnSync("npm", args, options)
}

function run(command, args, cwd = root) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", timeout: 120000 })
  assert.ifError(result.error)
  assert.equal(result.status, 0, `${command} ${args.join(" ")}\n${result.stdout ?? ""}\n${result.stderr ?? ""}`)
  return result
}

function publish(args, cwd) {
  const result = spawnNpm(args, { cwd, stdio: "inherit" })
  assert.ifError(result.error)
  if (result.status !== 0) throw new Error(`npm ${args.join(" ")} failed with exit ${result.status}`)
}

try {
  const positional = []
  let dryRun = false
  for (const arg of process.argv.slice(2)) {
    if (arg === "--dry-run" && !dryRun) dryRun = true
    else if (arg.startsWith("--")) throw new Error(`unknown option ${arg}`)
    else positional.push(arg)
  }
  if (positional.length !== 3) throw new Error("usage: publish-platform-npm.mjs <artifact-directory> <target> <new-work-directory> [--dry-run]")
  const artifactDir = resolve(positional[0])
  const target = positional[1]
  const work = resolve(positional[2])
  const extension = TARGETS.get(target)
  if (!extension) throw new Error(`unsupported target ${target}`)

  const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version
  const asset = `stop-ai-slop-${version}-${target}.${extension}`
  const files = readdirSync(artifactDir, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name)
  assert.deepEqual(files, [asset], `artifact for ${target} must contain exactly ${asset}`)

  mkdirSync(work)
  const unpacked = join(work, "artifact")
  const packageDir = join(work, "package")
  mkdirSync(unpacked)
  copyFileSync(join(artifactDir, asset), join(work, asset))
  if (extension === "zip") run("unzip", ["-qq", `../${asset}`, "-d", "."], unpacked)
  else run("tar", ["--force-local", "-xzf", `../${asset}`], unpacked)
  const roots = readdirSync(unpacked, { withFileTypes: true }).map((entry) => entry.name)
  assert.deepEqual(roots, [`stop-ai-slop-${target}`], `archive for ${target} has wrong root`)

  run(process.execPath, ["skill/scripts/rust/package-npm.mjs", "stage", join(unpacked, `stop-ai-slop-${target}`), packageDir])
  const meta = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"))
  const name = `@stop-ai-slop/${target}`
  const [os, cpu] = target.split("-")
  assert.equal(meta.name, name)
  assert.equal(meta.version, version, "platform package version must exactly match the release tag version")
  assert.deepEqual(meta.os, [os])
  assert.deepEqual(meta.cpu, [cpu])
  const mainPackage = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  assert.equal(mainPackage.optionalDependencies?.[name], version, "main package optionalDependencies must exactly match the platform package")

  const registry = "https://registry.npmjs.org"
  const view = spawnNpm(["view", `${name}@${version}`, "version", `--registry=${registry}`], { encoding: "utf8" })
  const published = view.status === 0 && view.stdout.trim() === version
  if (published && !dryRun) {
    console.log(`npm platform package: ${name}@${version} already published, skipping`)
  } else {
    const args = ["publish", "--provenance", "--access", "public", `--registry=${registry}`]
    if (dryRun) args.push("--dry-run")
    publish(args, packageDir)
    console.log(`npm platform package: ${name}@${version} ${dryRun ? "dry-run validated" : "published"}`)
  }
} catch (error) {
  console.error(`npm platform package: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
