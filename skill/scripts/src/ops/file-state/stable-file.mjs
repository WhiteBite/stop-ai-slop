import { randomBytes } from "node:crypto"
import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, linkSync, lstatSync, openSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { sameFileVersion } from "../../runtime/file-version.mjs"
import { readWithGrowthProbe } from "../../runtime/bounded-read.mjs"
import { assertNoSymlinkComponents } from "../../../vendor/harness-kit/src/atomic.mjs"

export const MAX_INSTALL_BYTES = 4 * 1024 * 1024

// The marker segment makes orphaned temps attributable to this tool across all writeStableFile* callers.
const TEMP_TAG = "stop-ai-slop"
const STALE_TEMP_RE = /^\..*\.stop-ai-slop\.\d+\.[0-9a-f]{24}\.tmp$/
export const STALE_TEMP_MS = 5 * 60 * 1000

export function modeOf(snapshot) {
  return Number(snapshot.info.mode & 0o7777n)
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true } catch (error) { return error?.code !== "ESRCH" }
}

// Stale = dead owner pid or older than STALE_TEMP_MS; a live pid's fresh temp is never touched, so concurrent installs are not raced by cleanup itself.
export function sweepStaleTemps(dir, { now = Date.now(), maxAgeMs = STALE_TEMP_MS } = {}) {
  let entries
  try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return [] }
  const removed = []
  for (const entry of entries) {
    if (!entry.isFile() || !STALE_TEMP_RE.test(entry.name)) continue
    const pid = Number(/\.stop-ai-slop\.(\d+)\./.exec(entry.name)?.[1])
    if (pid === process.pid) continue
    const file = join(dir, entry.name)
    let stale = Number.isInteger(pid) && pid > 0 && !pidAlive(pid)
    if (!stale) {
      try { stale = now - statSync(file).mtimeMs > maxAgeMs } catch { stale = false }
    }
    if (stale) {
      try { rmSync(file, { force: true }); removed.push(entry.name) } catch { /* best-effort cleanup */ }
    }
  }
  return removed
}

function checkInfo(info, label) {
  if (!info.isFile() || info.nlink !== 1n) throw new Error(`${label} must be a regular single-link file`)
  if (info.size > BigInt(MAX_INSTALL_BYTES)) throw new Error(`${label} exceeds 4 MiB`)
}

function sameVersion(a, b) {
  return sameFileVersion(a, b) && a.mode === b.mode && a.nlink === b.nlink
}

function readOpenedFile(path, label, before) {
  checkInfo(before, label)
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const opened = fstatSync(fd, { bigint: true })
    checkInfo(opened, label)
    if (!sameVersion(before, opened)) throw new Error(`${label} changed before reading`)
    const bytes = readWithGrowthProbe(fd, Number(opened.size))
    const after = fstatSync(fd, { bigint: true })
    const current = lstatSync(path, { bigint: true })
    checkInfo(after, label); checkInfo(current, label)
    if (!sameVersion(opened, after) || !sameVersion(after, current) || BigInt(bytes.length) !== after.size) throw new Error(`${label} changed during reading`)
    return { bytes, info: after }
  } finally { closeSync(fd) }
}

export function readStableFile(path, label) {
  assertNoSymlinkComponents(path)
  return readOpenedFile(path, label, lstatSync(path, { bigint: true }))
}

export function readOptionalStableFile(path, label) {
  assertNoSymlinkComponents(path)
  let before
  try { before = lstatSync(path, { bigint: true }) } catch (error) {
    if (error?.code === "ENOENT") return null
    throw error
  }
  return readOpenedFile(path, label, before)
}

export function assertSnapshot(path, original, label) {
  const current = readStableFile(path, label)
  if (!sameVersion(original.info, current.info) || !original.bytes.equals(current.bytes)) throw new Error(`${label} changed before replacement`)
}

// Optimistic checks are not a filesystem transaction; parent and rename races remain.
export function writeStableFileBytes(path, original, bytes, label, mode) {
  if (bytes.length > MAX_INSTALL_BYTES) throw new Error(`updated ${label} exceeds 4 MiB`)
  if (original && (original.info.mode & 0o222n) === 0n) throw new Error(`${label} is read-only`)
  assertNoSymlinkComponents(path)
  const temp = join(dirname(path), `.${basename(path)}.${TEMP_TAG}.${process.pid}.${randomBytes(12).toString("hex")}.tmp`)
  let fd = null, created = false
  try {
    fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600)
    created = true
    writeFileSync(fd, bytes)
    if (process.platform !== "win32") fchmodSync(fd, mode)
    fsyncSync(fd)
    closeSync(fd); fd = null
    if (original) {
      assertSnapshot(path, original, label)
      assertNoSymlinkComponents(path)
      renameSync(temp, path)
      created = false
    } else {
      assertNoSymlinkComponents(path)
      // A hard link publishes a complete new file only if no target exists.
      linkSync(temp, path)
    }
  } finally {
    try { if (fd !== null) closeSync(fd) } finally { if (created) rmSync(temp, { force: true }) }
  }
}

export function writeStableFile(path, original, text, label, mode) {
  return writeStableFileBytes(path, original, Buffer.from(text, "utf8"), label, mode)
}
