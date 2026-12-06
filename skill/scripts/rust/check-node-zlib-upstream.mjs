#!/usr/bin/env node
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { readStableFile } from "../src/ops/file-state/stable-file.mjs"

const root = fileURLToPath(new URL("../../../crates/slop-prose/vendor/node-zlib/", import.meta.url))
const checker = fileURLToPath(new URL("./check-node-zlib.mjs", import.meta.url))
const MAX_SOURCE_BYTES = 4 * 1024 * 1024

// Compare Git objects, not the checkout's potentially modified working files.
export function verifyUpstream(repo, local, commit, files) {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("invalid upstream commit")
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" }
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES", "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_REPLACE_REF_BASE", "GIT_NAMESPACE"]) delete env[key]
  function git(args) {
    const out = spawnSync("git", ["-c", "core.fsmonitor=false", ...args], { cwd: repo, env, encoding: null, timeout: 10000, maxBuffer: MAX_SOURCE_BYTES })
    if (out.error || out.status !== 0 || out.signal) throw new Error(`upstream Git failed: ${out.error?.message ?? out.stderr?.toString("utf8").trim() ?? out.signal}`)
    return out.stdout
  }
  if (git(["rev-parse", "--verify", `${commit}^{commit}`]).toString("ascii").trim() !== commit) throw new Error("upstream commit differs from pin")
  let count = 0
  for (const name of files) {
    if (name === "CHROMIUM-LICENSE") continue
    if (typeof name !== "string" || !/^[A-Za-z0-9._/-]+$/.test(name) || name.split("/").some((s) => !s || s === "." || s === "..")) throw new Error("invalid upstream source path")
    const original = git(["show", `${commit}:deps/zlib/${name}`])
    const vendored = readStableFile(join(local, name), `vendored ${name}`).bytes
    if (!original.equals(vendored)) throw new Error(`upstream source mismatch: ${name}`)
    count++
  }
  if (!count) throw new Error("no upstream source files")
  return count
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw new Error("usage: node check-node-zlib-upstream.mjs <local-node-git-repository>")
    const integrity = spawnSync(process.execPath, [checker], { stdio: "inherit", timeout: 30000 })
    if (integrity.error || integrity.status !== 0) throw new Error("vendored source integrity check failed")
    const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"))
    const count = verifyUpstream(resolve(process.argv[2]), root, manifest.commit, Object.keys(manifest.files))
    console.log(`node-zlib: ${count} files match upstream Git commit ${manifest.commit}; Chromium license is checked separately by manifest`)
  } catch (error) { console.error(`node-zlib provenance: ${error.message}`); process.exitCode = 1 }
}
