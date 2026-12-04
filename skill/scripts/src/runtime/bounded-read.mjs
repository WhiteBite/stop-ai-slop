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
