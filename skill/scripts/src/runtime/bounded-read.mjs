import { readSync } from "node:fs"

export function readWithGrowthProbe(fd, size) {
  if (!Number.isSafeInteger(size) || size < 0) throw new Error("invalid bounded read size")
  const buffer = Buffer.allocUnsafe(size + 1)
  let used = 0
  while (used < buffer.length) {
    const count = readSync(fd, buffer, used, buffer.length - used, null)
    if (count === 0) break
    used += count
  }
  return buffer.subarray(0, used)
}

// Best-effort metadata comparison; this is not an atomic snapshot or trust boundary.
export function sameFileVersion(a, b) {
  return a.isFile() && b.isFile() && a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs
}
