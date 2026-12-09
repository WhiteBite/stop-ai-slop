import { mkdirSync } from "node:fs"
import { dirname } from "node:path"
import { assertNoSymlinkComponents } from "../../../vendor/harness-kit/src/atomic.mjs"
import { MAX_INSTALL_BYTES, assertSnapshot, modeOf, readOptionalStableFile, writeStableFile } from "./stable-file.mjs"
import { decodeUtf8Strict } from "./text-snapshot.mjs"

export function ambiguousMarkers(text, open, close) {
  const lines = text.split(/\r?\n/)
  const openings = lines.filter((line) => line.includes(open))
  const closings = lines.filter((line) => line.includes(close))
  if (openings.length === 0 && closings.length === 0) return false
  if (openings.length !== 1 || closings.length !== 1) return true
  if (openings[0] !== open || closings[0] !== close) return true
  return lines.indexOf(open) >= lines.indexOf(close)
}

export function prepareGitHook(path, block, alternatives, open, close, label) {
  const snapshot = readOptionalStableFile(path, label)
  let text = null
  if (snapshot) {
    try { text = decodeUtf8Strict(snapshot.bytes) } catch { throw new Error(`${label} is not valid UTF-8`) }
    if (text.includes("\0")) throw new Error(`${label} contains NUL`)
  }
  const hasMarkers = text !== null && (text.includes(open) || text.includes(close))
  if (hasMarkers && ambiguousMarkers(text, open, close)) throw new Error(`${label} contains ambiguous stop-ai-slop markers; review it manually`)
  let next, action
  if (text === null) { next = `#!/bin/sh\n${block}`; action = "created" }
  else if (hasMarkers) {
    const start = text.indexOf(open), end = text.indexOf(close, start) + close.length
    if (!alternatives.includes(text.slice(start, end))) throw new Error(`${label} contains a modified or older stop-ai-slop block; review and migrate it manually`)
    const newlineLength = text.slice(end).startsWith("\r\n") ? 2 : text.slice(end).startsWith("\n") ? 1 : 0
    next = text.slice(0, start) + block + text.slice(end + newlineLength)
    action = "replaced"
  } else { next = text.replace(/\n?$/, "\n") + block; action = "appended" }
  if (Buffer.byteLength(next, "utf8") > MAX_INSTALL_BYTES) throw new Error(`updated ${label} exceeds 4 MiB`)
  const mode = snapshot ? modeOf(snapshot) | 0o100 : (0o600 & ~process.umask()) | 0o100
  const unchanged = snapshot && text === next && (process.platform === "win32" || modeOf(snapshot) === mode)
  if (!unchanged && snapshot && (snapshot.info.mode & 0o222n) === 0n) throw new Error(`${label} is read-only`)
  return { snapshot, next, mode, action: unchanged ? "unchanged" : action }
}

export function preparePrecommit(path, block, alternatives, open, close) {
  return prepareGitHook(path, block, alternatives, open, close, "pre-commit")
}

export function installGitHook(path, plan, label) {
  if (plan.action === "unchanged") {
    assertSnapshot(path, plan.snapshot, label)
    return plan.action
  }
  assertNoSymlinkComponents(path)
  mkdirSync(dirname(path), { recursive: true })
  assertNoSymlinkComponents(path)
  writeStableFile(path, plan.snapshot, plan.next, label, plan.mode)
  return plan.action
}

export function installPrecommit(path, plan) {
  return installGitHook(path, plan, "pre-commit")
}
