#!/usr/bin/env node
import { createHash } from "node:crypto"
import { chmodSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { packageVersion } from "../src/runtime/version.mjs"

const TARGETS = new Set(["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64", "win32-x64", "win32-arm64"])
const MAX_SIZE = 256 * 1024 * 1024
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex")
const filename = (target) => target.startsWith("win32-") ? "stop-ai-slop.exe" : "stop-ai-slop"
function regularFile(path) {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.size < 64 || stat.size > MAX_SIZE) throw new Error(`not a supported regular binary: ${path}`)
  return readFileSync(path)
}
function matchesTarget(bytes, target) {
  if (target.startsWith("linux-")) {
    if (bytes.subarray(0, 4).toString("hex") !== "7f454c46" || bytes[4] !== 2 || bytes[5] !== 1) return false
    return bytes.readUInt16LE(18) === (target === "linux-x64" ? 62 : 183)
  }
  if (target.startsWith("darwin-")) {
    if (bytes.subarray(0, 4).toString("hex") !== "cffaedfe") return false
    return bytes.readUInt32LE(4) === (target === "darwin-x64" ? 0x01000007 : 0x0100000c)
  }
  if (bytes.subarray(0, 2).toString("ascii") !== "MZ") return false
  const offset = bytes.readUInt32LE(0x3c)
  if (offset > bytes.length - 6 || bytes.subarray(offset, offset + 4).toString("hex") !== "50450000") return false
  return bytes.readUInt16LE(offset + 4) === (target === "win32-x64" ? 0x8664 : 0xaa64)
}
function verify(dir) {
  if (!lstatSync(dir).isDirectory()) throw new Error("artifact path must be a real directory")
  const metaPath = join(dir, "manifest.json")
  const info = lstatSync(metaPath)
  if (!info.isFile() || info.size > 16384) throw new Error("invalid artifact manifest")
  const m = JSON.parse(readFileSync(metaPath, "utf8"))
  if (!m || typeof m !== "object" || Array.isArray(m) || Object.keys(m).sort().join(",") !== "file,name,schema,sha256,size,target,version") throw new Error("invalid artifact manifest structure")
  if (m.schema !== 1 || m.name !== "stop-ai-slop" || m.version !== packageVersion() || !TARGETS.has(m.target) || m.file !== filename(m.target) || !Number.isSafeInteger(m.size) || !/^[a-f0-9]{64}$/.test(m.sha256)) throw new Error("invalid artifact manifest values")
  if (readdirSync(dir).sort().join(",") !== ["manifest.json", m.file].sort().join(",")) throw new Error("unexpected artifact files")
  const bytes = regularFile(join(dir, m.file))
  if (bytes.length !== m.size || hash(bytes) !== m.sha256 || !matchesTarget(bytes, m.target)) throw new Error("binary digest, size or target mismatch")
  return m
}
function stage(binary, target, dir) {
  if (!TARGETS.has(target)) throw new Error(`unsupported target: ${target}`)
  const bytes = regularFile(binary)
  if (!matchesTarget(bytes, target)) throw new Error("binary header does not match target")
  const metadata = { schema: 1, name: "stop-ai-slop", version: packageVersion(), target, file: filename(target), size: bytes.length, sha256: hash(bytes) }
  mkdirSync(dir)
  const path = join(dir, metadata.file)
  writeFileSync(path, bytes, { flag: "wx", mode: 0o755 })
  if (!target.startsWith("win32-")) chmodSync(path, 0o755)
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(metadata, null, 2) + "\n", { flag: "wx" })
  return verify(dir)
}
try {
  const [command, ...args] = process.argv.slice(2)
  let result
  if (command === "stage" && args.length === 3) result = stage(resolve(args[0]), args[1], resolve(args[2]))
  else if (command === "verify" && args.length === 1) result = verify(resolve(args[0]))
  else throw new Error("usage: package-native.mjs stage <binary> <target> <new-directory> | verify <directory>")
  console.log(`native artifact: ${result.target} ${result.sha256} (${result.size} bytes)`)
} catch (error) {
  console.error(`native artifact: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
