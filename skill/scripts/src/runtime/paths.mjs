import { existsSync, readdirSync, statSync } from "node:fs"
import { join, relative, resolve, sep } from "node:path"

export function toRel(root, absPath) {
  return relative(root, absPath).split(sep).join("/")
}

export function isExcludedPath(rel, excludePaths) {
  return excludePaths.some((p) => rel === p || rel.startsWith(p + "/"))
}

export function collectMatchingFiles(paths, root, predicate, excludePaths = [], skippedSegments = new Set()) {
  const out = new Set()
  const walk = (dir) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = join(dir, entry.name)
      const rel = toRel(root, full)
      if (entry.isDirectory()) {
        if (skippedSegments.has(entry.name) || isExcludedPath(rel, excludePaths)) continue
        walk(full)
      } else if (predicate(rel) && !isExcludedPath(rel, excludePaths)) {
        out.add(full)
      }
    }
  }
  for (const p of paths) {
    const abs = resolve(root, p)
    if (!existsSync(abs)) continue
    const rel = toRel(root, abs)
    if (statSync(abs).isDirectory()) walk(abs)
    else if (predicate(rel) && !isExcludedPath(rel, excludePaths)) out.add(abs)
  }
  return [...out].sort()
}
