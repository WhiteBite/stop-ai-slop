#!/usr/bin/env node
import { createHash } from "node:crypto"
import { chmodSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname, join, parse, relative, resolve, sep } from "node:path"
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
function checkParentDirectories(path) {
  const parent = dirname(path)
  const root = parse(parent).root
  let current = root
  for (const part of parent.slice(root.length).split(sep).filter(Boolean)) {
    current = join(current, part)
    if (!lstatSync(current).isDirectory()) throw new Error(`install parent must be a real directory: ${current}`)
  }
}
function install(source, expected, destination) {
  if (!/^[a-f0-9]{64}$/.test(expected)) throw new Error("expected SHA-256 must be 64 lowercase hex characters")
  const rel = relative(source, destination)
  if (rel === "" || (!rel.startsWith(".." + sep) && rel !== ".." && !parse(rel).root)) throw new Error("destination must not be inside artifact")
  checkParentDirectories(destination)
  const metadata = verify(source)
  if (metadata.target !== `${process.platform}-${process.arch}`) throw new Error("artifact target does not match current platform")
  if (metadata.sha256 !== expected) throw new Error("artifact digest differs from expected SHA-256")
  const bytes = regularFile(join(source, metadata.file))
  if (bytes.length !== metadata.size || hash(bytes) !== expected || !matchesTarget(bytes, metadata.target)) throw new Error("artifact changed during install")
  mkdirSync(destination, { mode: 0o700 })
  let binaryWritten = false
  let manifestWritten = false
  try {
    const path = join(destination, metadata.file)
    writeFileSync(path, bytes, { flag: "wx", mode: 0o755 }); binaryWritten = true
    if (!metadata.target.startsWith("win32-")) chmodSync(path, 0o755)
    writeFileSync(join(destination, "manifest.json"), JSON.stringify(metadata, null, 2) + "\n", { flag: "wx" }); manifestWritten = true
    return verify(destination)
  } catch (error) {
    if (manifestWritten) { try { unlinkSync(join(destination, "manifest.json")) } catch {} }
    if (binaryWritten) { try { unlinkSync(join(destination, metadata.file)) } catch {} }
    try { rmdirSync(destination) } catch {}
    throw error
  }
}
try {
  const [command, ...args] = process.argv.slice(2)
  let result
  if (command === "stage" && args.length === 3) result = stage(resolve(args[0]), args[1], resolve(args[2]))
  else if (command === "verify" && args.length === 1) result = verify(resolve(args[0]))
  else if (command === "install" && args.length === 3) result = install(resolve(args[0]), args[1], resolve(args[2]))
  else throw new Error("usage: package-native.mjs stage <binary> <target> <new-directory> | verify <directory> | install <artifact> <expected-sha256> <new-directory>")
  console.log(`native artifact: ${result.target} ${result.sha256} (${result.size} bytes)`)
  if (command === "install") console.log(`installed binary: ${join(resolve(args[2]), result.file)}`)
} catch (error) {
  console.error(`native artifact: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
