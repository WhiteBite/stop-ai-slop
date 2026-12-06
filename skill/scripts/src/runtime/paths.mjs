import { lstatSync, opendirSync, realpathSync } from "node:fs"
import { basename, dirname, join, relative, resolve, sep } from "node:path"
import { assertNoSymlinkComponents } from "../../vendor/harness-kit/src/atomic.mjs"

export const MAX_WALK_ENTRIES = 100000
export const MAX_WALK_DEPTH = 64
export const MAX_SELECTED_FILES = 10000

export function toRel(root, absPath) {
  return relative(root, absPath).split(sep).join("/")
}

// Call after the normal path safety check; Windows Git and Node may use different aliases.
function windowsPhysicalPath(path) {
  let current = resolve(path)
  const suffix = []
  for (let i = 0; i <= 128; i++) {
    try { return join(realpathSync.native(current), ...suffix) } catch (error) {
      if (error?.code !== "ENOENT") throw error
      const parent = dirname(current)
      if (parent === current || i === 128) throw error
      suffix.unshift(basename(current)); current = parent
    }
  }
  throw new Error("path exceeds resolution depth")
}

export function toRelPhysical(root, path) {
  return process.platform === "win32" ? toRel(windowsPhysicalPath(root), windowsPhysicalPath(path)) : toRel(root, path)
}

export function isExcludedPath(rel, excludePaths) {
  return excludePaths.some((p) => rel === p || rel.startsWith(p + "/"))
}

export function selectedPath(path) {
  assertNoSymlinkComponents(path)
  return lstatSync(path)
}

export function addSelected(out, path) {
  out.add(path)
  if (out.size > MAX_SELECTED_FILES) throw new Error("selection exceeds 10000 files")
}

// Bounds directory traversal itself, not just the files returned to a scanner.
export function walkMatchingFiles(dirs, root, predicate, excludePaths = [], skippedSegments = new Set(), out = new Set(), shouldEnter = () => true) {
  const stack = dirs.map((dir) => ({ dir, depth: 0 })), visited = new Set()
  let count = 0
  while (stack.length > 0) {
    const { dir, depth } = stack.pop()
    if (visited.has(dir)) continue
    visited.add(dir)
    if (depth > MAX_WALK_DEPTH) throw new Error("directory traversal exceeds depth 64")
    const info = selectedPath(dir)
    if (!info.isDirectory()) throw new Error(`directory changed during traversal: ${dir}`)
    const handle = opendirSync(dir)
    try {
      let entry
      while ((entry = handle.readSync()) !== null) {
        if (++count > MAX_WALK_ENTRIES) throw new Error("directory traversal exceeds 100000 entries")
        const full = join(dir, entry.name), rel = toRel(root, full)
        if (isExcludedPath(rel, excludePaths)) continue
        if (entry.isDirectory()) {
          if (!skippedSegments.has(entry.name) && shouldEnter(entry.name, rel)) stack.push({ dir: full, depth: depth + 1 })
        } else if (predicate(rel)) addSelected(out, full)
      }
    } finally { handle.closeSync() }
  }
  return out
}

export function collectMatchingFiles(paths, root, predicate, excludePaths = [], skippedSegments = new Set()) {
  if (paths.length > MAX_SELECTED_FILES) throw new Error("selection exceeds 10000 paths")
  const out = new Set(), dirs = []
  for (const p of paths) {
    const abs = resolve(root, p), info = selectedPath(abs), rel = toRel(root, abs)
    if (isExcludedPath(rel, excludePaths)) continue
    if (info.isDirectory()) dirs.push(abs)
    else if (predicate(rel)) addSelected(out, abs)
  }
  return [...walkMatchingFiles(dirs, root, predicate, excludePaths, skippedSegments, out)].sort()
}
