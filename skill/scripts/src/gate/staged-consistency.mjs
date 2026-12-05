import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { join } from "node:path"
import { readStableFile } from "../ops/file-state/stable-file.mjs"
import { GIT_OPTIONS, gitErrorText } from "../runtime/git.mjs"

// Refuse mixed index/working-tree context for partially staged files.
export function assertStagedConsistency(root, changes) {
  const wanted = new Set([...changes].filter(([, entry]) => !entry.isDeleted).map(([rel]) => rel))
  if (wanted.size > 10000) throw new Error("staged diff exceeds 10000 files")
  if (wanted.size === 0) return
  let bytes
  try {
    bytes = execFileSync("git", ["-c", "core.fsmonitor=false", "ls-files", "--stage", "-z"], {
      ...GIT_OPTIONS, cwd: root, maxBuffer: 32 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
    })
  } catch (error) { throw new Error(`staged index lookup failed: ${gitErrorText(error)}`) }
  let text
  try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) }
  catch { throw new Error("staged index contains non-UTF-8 paths") }
  if (text !== "" && !text.endsWith("\0")) throw new Error("incomplete staged index")
  const found = new Map()
  const records = text === "" ? [] : text.slice(0, -1).split("\0")
  if (records.length > 100000) throw new Error("staged index exceeds 100000 entries")
  for (const record of records) {
    const match = /^(\d{6}) ([0-9a-f]+) ([0-3])\t([\s\S]+)$/.exec(record)
    if (!match || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(match[2])) throw new Error("invalid staged index entry")
    if (!wanted.has(match[4])) continue
    if (match[3] !== "0" || !["100644", "100755"].includes(match[1]) || found.has(match[4])) throw new Error(`unsupported staged index entry: ${JSON.stringify(match[4])}`)
    found.set(match[4], match[2])
  }
  let total = 0
  for (const rel of wanted) {
    const oid = found.get(rel)
    if (!oid) throw new Error(`staged index entry missing: ${JSON.stringify(rel)}`)
    const snapshot = readStableFile(join(root, rel), `staged source ${JSON.stringify(rel)}`)
    total += snapshot.bytes.length
    if (total > 256 * 1024 * 1024) throw new Error("staged sources exceed 256 MiB")
    const digest = createHash(oid.length === 40 ? "sha1" : "sha256").update(`blob ${snapshot.bytes.length}\0`).update(snapshot.bytes).digest("hex")
    if (digest !== oid) throw new Error(`working file differs from staged version: ${JSON.stringify(rel)}`)
  }
}
