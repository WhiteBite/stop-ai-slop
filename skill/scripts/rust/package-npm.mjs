#!/usr/bin/env node
import { copyFileSync, chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const TARGETS = new Set(["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64", "win32-x64", "win32-arm64"])

function stage(artifact, out) {
  const verified = spawnSync(process.execPath, [fileURLToPath(new URL("package-native.mjs", import.meta.url)), "verify", artifact], { encoding: "utf8" })
  if (verified.status !== 0) throw new Error(`artifact failed package-native verify: ${verified.stderr.trim()}`)
  const manifest = JSON.parse(readFileSync(join(artifact, "manifest.json"), "utf8"))
  if (!TARGETS.has(manifest.target)) throw new Error(`unsupported target ${manifest.target}`)
  const [os, cpu] = manifest.target.split("-")
  mkdirSync(out)
  mkdirSync(join(out, "bin"))
  const binary = join(out, "bin", manifest.file)
  copyFileSync(join(artifact, manifest.file), binary)
  if (!manifest.target.startsWith("win32-")) chmodSync(binary, 0o755)
  copyFileSync(join(artifact, "manifest.json"), join(out, "manifest.json"))
  const meta = {
    name: `@stop-ai-slop/${manifest.target}`,
    version: manifest.version,
    description: `Native stop-ai-slop scanner binary for ${manifest.target}. Installed as an optional dependency of stop-ai-slop; not meant for direct use.`,
    license: "MIT",
    os: [os],
    cpu: [cpu],
    files: ["bin/", "manifest.json"],
    repository: { type: "git", url: "git+https://github.com/WhiteBite/stop-ai-slop.git" },
    publishConfig: { access: "public" }
  }
  writeFileSync(join(out, "package.json"), JSON.stringify(meta, null, 2) + "\n", { flag: "wx" })
  return manifest
}

try {
  const [command, ...args] = process.argv.slice(2)
  if (command !== "stage" || args.length !== 2) throw new Error("usage: package-npm.mjs stage <verified-artifact-directory> <new-package-directory>")
  const manifest = stage(resolve(args[0]), resolve(args[1]))
  console.log(`npm platform package: @stop-ai-slop/${manifest.target}@${manifest.version} staged at ${resolve(args[1])}`)
} catch (error) {
  console.error(`npm platform package: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
