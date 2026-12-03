import { closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readSync, readdirSync, realpathSync, rmSync, chmodSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { isAbsolute, join, relative, resolve, sep } from "node:path"
import { TextDecoder } from "node:util"
import { sameFileVersion } from "../../runtime/file-version.mjs"

const SKIP_COPY = new Set([".git", "node_modules", ".stop-ai-slop", ".next", "dist", "build", "target", ".venv"])
const MAX_FILE_BYTES = 4 * 1024 * 1024
const MAX_TOTAL_BYTES = 256 * 1024 * 1024
const MAX_ENTRIES = 10000
const MAX_DEPTH = 64

// These metadata checks narrow races but do not make directory traversal atomic.
export function readMutationFile(path) {
  const before = lstatSync(path, { bigint: true })
  if (!before.isFile() || before.size > BigInt(MAX_FILE_BYTES)) throw new Error(`mutation file is not regular or exceeds 4 MiB: ${path}`)
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const opened = fstatSync(fd, { bigint: true })
    if (!sameFileVersion(before, opened)) throw new Error(`mutation file changed before reading: ${path}`)
    const buffer = Buffer.allocUnsafe(Number(opened.size) + 1)
    let used = 0
    while (used < buffer.length) {
      const count = readSync(fd, buffer, used, buffer.length - used, null)
      if (count === 0) break
      used += count
    }
    const after = fstatSync(fd, { bigint: true })
    const current = lstatSync(path, { bigint: true })
    if (!sameFileVersion(opened, after) || !sameFileVersion(after, current) || BigInt(used) !== after.size) throw new Error(`mutation file changed during reading: ${path}`)
    return { bytes: buffer.subarray(0, used), mode: Number(opened.mode & 0o777n) }
  } finally {
    closeSync(fd)
  }
}

export function assertMutationPath(root, path, allowDirectory = false) {
  const absRoot = resolve(root)
  const abs = resolve(absRoot, path)
  const rel = relative(absRoot, abs)
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error(`slop-gate: --mutate path outside workspace: ${path}`)
  let current = absRoot
  const parts = rel ? rel.split(sep) : []
  const rootInfo = lstatSync(current)
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw new Error("slop-gate: --mutate workspace must be a directory, not a symlink")
  for (const [index, part] of parts.entries()) {
    current = join(current, part)
    const info = lstatSync(current)
    if (info.isSymbolicLink()) throw new Error(`slop-gate: --mutate refuses symlink path: ${path}`)
    if (index < parts.length - 1 && !info.isDirectory()) throw new Error(`slop-gate: --mutate parent is not a directory: ${path}`)
    if (index === parts.length - 1 && !info.isFile() && !(allowDirectory && info.isDirectory())) throw new Error(`slop-gate: --mutate requires a regular file: ${path}`)
  }
  if (!allowDirectory && parts.length === 0) throw new Error("slop-gate: --mutate requires a regular file")
}

function copyTree(source, destination) {
  let count = 0
  let total = 0
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
  function walk(src, dst, depth) {
    if (depth > MAX_DEPTH) throw new Error("workspace nesting exceeds mutation copy limit")
    const info = lstatSync(src)
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`mutation directory changed or is a symlink: ${src}`)
    mkdirSync(dst, { mode: 0o700 })
    for (const nameBytes of readdirSync(src, { encoding: "buffer" })) {
      let name
      try { name = decoder.decode(nameBytes) } catch { throw new Error("non-UTF-8 workspace path") }
      if (SKIP_COPY.has(name)) continue
      if (++count > MAX_ENTRIES) throw new Error("workspace exceeds mutation copy entry limit")
      const path = join(src, name)
      const target = join(dst, name)
      const entry = lstatSync(path)
      if (entry.isSymbolicLink()) throw new Error(`symlink in mutation workspace: ${path}`)
      if (entry.isDirectory()) walk(path, target, depth + 1)
      else if (entry.isFile()) {
        const { bytes, mode } = readMutationFile(path)
        total += bytes.length
        if (total > MAX_TOTAL_BYTES) throw new Error("workspace exceeds mutation copy size limit")
        writeFileSync(target, bytes, { flag: "wx", mode: 0o600 })
        chmodSync(target, mode)
      } else throw new Error(`non-regular entry in mutation workspace: ${path}`)
    }
  }
  walk(source, destination, 0)
}

export function createMutationWorkspace(root) {
  const canonicalRoot = realpathSync(root)
  const tempParent = realpathSync(tmpdir())
  const rel = relative(canonicalRoot, tempParent)
  if (rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))) throw new Error("mutation temporary directory must be outside workspace")
  const dir = mkdtempSync(join(tempParent, "slop-mutation-"))
  try {
    const seed = join(dir, "seed")
    copyTree(root, seed)
    return {
      seed,
      copy(name) {
        const target = join(dir, name)
        copyTree(seed, target)
        return target
      },
      remove(path) { rmSync(path, { recursive: true, force: true }) },
      dispose() { rmSync(dir, { recursive: true, force: true }) },
    }
  } catch (error) {
    rmSync(dir, { recursive: true, force: true })
    throw error
  }
}
