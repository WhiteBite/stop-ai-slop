import { randomBytes } from "node:crypto"
import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { sameFileVersion } from "../runtime/file-version.mjs"
import { readWithGrowthProbe } from "../runtime/bounded-read.mjs"
import { assertNoSymlinkComponents } from "../../vendor/harness-kit/src/atomic.mjs"

const MAX_PACKAGE_BYTES = 4 * 1024 * 1024

function checkInfo(info) {
  if (!info.isFile() || info.nlink !== 1n) throw new Error("package.json must be a regular single-link file")
  if (info.size > BigInt(MAX_PACKAGE_BYTES)) throw new Error("package.json exceeds 4 MiB")
}

export function readPackageFile(path) {
  assertNoSymlinkComponents(path)
  const before = lstatSync(path, { bigint: true })
  checkInfo(before)
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const opened = fstatSync(fd, { bigint: true })
    checkInfo(opened)
    if (!sameFileVersion(before, opened)) throw new Error("package.json changed before reading")
    const bytes = readWithGrowthProbe(fd, Number(opened.size))
    const after = fstatSync(fd, { bigint: true })
    const current = lstatSync(path, { bigint: true })
    checkInfo(after); checkInfo(current)
    if (!sameFileVersion(opened, after) || !sameFileVersion(after, current) || BigInt(bytes.length) !== after.size) throw new Error("package.json changed during reading")
    return { bytes, info: after }
  } finally { closeSync(fd) }
}

// An optimistic check narrows races, but rename and multi-file installation are not transactional.
export function replacePackageFile(path, original, text) {
  const bytes = Buffer.from(text, "utf8")
  if (bytes.length > MAX_PACKAGE_BYTES) throw new Error("updated package.json exceeds 4 MiB")
  if ((original.info.mode & 0o222n) === 0n) throw new Error("package.json is read-only")
  assertNoSymlinkComponents(path)
  const temp = join(dirname(path), `.${basename(path)}.${process.pid}.${randomBytes(12).toString("hex")}.tmp`)
  let fd = null, created = false
  try {
    fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600)
    created = true
    writeFileSync(fd, bytes)
    if (process.platform !== "win32") fchmodSync(fd, Number(original.info.mode & 0o7777n))
    fsyncSync(fd)
    closeSync(fd); fd = null
    const current = readPackageFile(path)
    if (!sameFileVersion(original.info, current.info) || !original.bytes.equals(current.bytes)) throw new Error("package.json changed before replacement")
    assertNoSymlinkComponents(path)
    renameSync(temp, path)
    created = false
  } finally {
    if (fd !== null) closeSync(fd)
    if (created) rmSync(temp, { force: true })
  }
}
