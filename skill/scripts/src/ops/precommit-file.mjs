import { mkdirSync } from "node:fs"
import { dirname } from "node:path"
import { TextDecoder } from "node:util"
import { assertNoSymlinkComponents } from "../../vendor/harness-kit/src/atomic.mjs"
import { MAX_INSTALL_BYTES, assertSnapshot, readStableFile, writeStableFile } from "./stable-file.mjs"

export function preparePrecommit(path, block, alternatives, open, close) {
  let snapshot
  try { snapshot = readStableFile(path, "pre-commit") } catch (error) {
    if (error?.code !== "ENOENT") throw error
    snapshot = null
  }
  let text = null
  if (snapshot) {
    try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(snapshot.bytes) } catch { throw new Error("pre-commit is not valid UTF-8") }
    if (text.includes("\0")) throw new Error("pre-commit contains NUL")
  }
  const lines = text?.split(/\r?\n/) ?? []
  const openings = lines.filter((line) => line.includes(open)), closings = lines.filter((line) => line.includes(close))
  const hasMarkers = openings.length || closings.length
  if (hasMarkers && (openings.length !== 1 || closings.length !== 1 || openings[0] !== open || closings[0] !== close || lines.indexOf(open) >= lines.indexOf(close))) throw new Error("pre-commit contains ambiguous stop-ai-slop markers; review it manually")
  let next, action
  if (text === null) { next = `#!/bin/sh\n${block}`; action = "created" }
  else if (hasMarkers) {
    const start = text.indexOf(open), end = text.indexOf(close, start) + close.length
    if (!alternatives.includes(text.slice(start, end))) throw new Error("pre-commit contains a modified or older stop-ai-slop block; review and migrate it manually")
    const newlineLength = text.slice(end).startsWith("\r\n") ? 2 : text.slice(end).startsWith("\n") ? 1 : 0
    next = text.slice(0, start) + block + text.slice(end + newlineLength)
    action = "replaced"
  } else { next = text.replace(/\n?$/, "\n") + block; action = "appended" }
  if (Buffer.byteLength(next, "utf8") > MAX_INSTALL_BYTES) throw new Error("updated pre-commit exceeds 4 MiB")
  const mode = snapshot ? Number(snapshot.info.mode & 0o7777n) | 0o100 : (0o600 & ~process.umask()) | 0o100
  const unchanged = snapshot && text === next && (process.platform === "win32" || Number(snapshot.info.mode & 0o7777n) === mode)
  if (!unchanged && snapshot && (snapshot.info.mode & 0o222n) === 0n) throw new Error("pre-commit is read-only")
  return { snapshot, next, mode, action: unchanged ? "unchanged" : action }
}

export function installPrecommit(path, plan) {
  if (plan.action === "unchanged") {
    assertSnapshot(path, plan.snapshot, "pre-commit")
    return plan.action
  }
  assertNoSymlinkComponents(path)
  mkdirSync(dirname(path), { recursive: true })
  assertNoSymlinkComponents(path)
  writeStableFile(path, plan.snapshot, plan.next, "pre-commit", plan.mode)
  return plan.action
}
