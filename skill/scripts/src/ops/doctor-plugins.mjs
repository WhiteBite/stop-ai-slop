import { lstatSync, opendirSync } from "node:fs"
import { join } from "node:path"
import { TextDecoder } from "node:util"
import { assertNoSymlinkComponents } from "../../vendor/harness-kit/src/atomic.mjs"
import { readOptionalStableFile } from "./file-state/stable-file.mjs"

const MAX_ENTRIES = 5000
const MAX_FILES = 256
const MAX_BYTES = 32 * 1024 * 1024

export function findDoctorPlugin(directory) {
  assertNoSymlinkComponents(directory)
  let info
  try { info = lstatSync(directory) } catch (error) {
    if (error?.code === "ENOENT") return null
    throw error
  }
  if (!info.isDirectory()) throw new Error("plugin path is not a directory")
  const dir = opendirSync(directory)
  let entries = 0, files = 0, total = 0
  try {
    for (;;) {
      const entry = dir.readSync()
      if (entry === null) break
      if (++entries > MAX_ENTRIES) throw new Error("plugin directory exceeds 5000 entries")
      if (!entry.isFile() || !entry.name.endsWith(".ts")) continue
      if (++files > MAX_FILES) throw new Error("plugin directory exceeds 256 TypeScript files")
      const snapshot = readOptionalStableFile(join(directory, entry.name), "plugin")
      if (snapshot === null) continue
      total += snapshot.bytes.length
      if (total > MAX_BYTES) throw new Error("plugin files exceed 32 MiB total")
      let text
      try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(snapshot.bytes) }
      catch { throw new Error("plugin is not valid UTF-8") }
      if (text.includes("comment-gate.ts")) return entry.name
    }
    return null
  } finally { dir.closeSync() }
}
