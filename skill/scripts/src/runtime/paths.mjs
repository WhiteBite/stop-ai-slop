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
export function windowsPhysicalPath(path) {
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

export function addSelected(out, path, limit = MAX_SELECTED_FILES) {
  out.add(path)
  if (out.size > limit) throw new Error(`selection exceeds ${limit} files`)
}

// Bounds directory traversal itself, not just the files returned to a scanner.
export function walkMatchingFiles(dirs, root, predicate, excludePaths = [], skippedSegments = new Set(), out = new Set(), shouldEnter = () => true, selectLimit = MAX_SELECTED_FILES) {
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
        } else if (predicate(rel)) addSelected(out, full, selectLimit)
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

const MAX_GLOB_PATTERN = 4096
const LIT = 0, STAR = 1, GLOB = 2, ANY1 = 3

// NFA simulation keeps matching linear in pattern×text; regex `.*` repetition backtracks exponentially.
function matchGlobTokens(tokens, text) {
  const n = text.length
  let reach = new Uint8Array(n + 1)
  reach[0] = 1
  for (const [kind, ch] of tokens) {
    const next = new Uint8Array(n + 1)
    if (kind === LIT) {
      for (let p = 0; p < n; p++) if (reach[p] === 1 && text[p] === ch) next[p + 1] = 1
    } else if (kind === ANY1) {
      for (let p = 0; p < n; p++) if (reach[p] === 1 && text[p] !== "/") next[p + 1] = 1
    } else {
      const any = kind === GLOB
      let open = false
      for (let p = 0; p <= n; p++) {
        if (reach[p] === 1) open = true
        if (open) next[p] = 1
        if (p < n && (any || text[p] !== "/")) continue
        open = false
      }
    }
    reach = next
  }
  return reach[n] === 1
}

// `*` stays inside a path segment, `**` crosses separators; both may match empty.
export function compileGlob(pattern, { questionMark = true, backslashIsSlash = true } = {}) {
  if (typeof pattern !== "string" || pattern.length === 0 || pattern.length > MAX_GLOB_PATTERN) {
    throw new Error("glob pattern must be a nonempty string of at most 4096 characters")
  }
  const tokens = []
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]
    if (c === "*") {
      if (pattern[i + 1] === "*") { tokens.push([GLOB]); i++ }
      else tokens.push([STAR])
    } else if (c === "?" && questionMark) tokens.push([ANY1])
    else if (c === "\\" && backslashIsSlash) tokens.push([LIT, "/"])
    else tokens.push([LIT, c])
  }
  return { test(text) { return matchGlobTokens(tokens, String(text)) } }
}
