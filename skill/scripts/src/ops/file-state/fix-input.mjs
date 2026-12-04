import { isAbsolute, relative, resolve, sep } from "node:path"
import { TextDecoder } from "node:util"
import { assertNoSymlinkComponents } from "../../../vendor/harness-kit/src/atomic.mjs"
import { readStableFile } from "./stable-file.mjs"

export const MAX_FIX_FILES = 10000
export const MAX_FIX_BYTES = 256 * 1024 * 1024

export function countFixBytes(total, next) {
  const sum = total + next
  if (sum > MAX_FIX_BYTES) throw new Error("fix scope exceeds 256 MiB")
  return sum
}

export function validateFixPaths(root, paths) {
  for (const path of paths) {
    const abs = resolve(root, path), rel = relative(root, abs)
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error(`fix path outside scan root: ${path}`)
    assertNoSymlinkComponents(abs)
  }
}

export function readFixInput(file, label) {
  const snapshot = readStableFile(file, label)
  let text
  try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(snapshot.bytes) }
  catch { throw new Error(`${label}: fixing non-UTF-8 files is unsupported`) }
  if (text.includes("\0")) throw new Error(`${label}: fixing binary files is unsupported`)
  const normalized = text.replaceAll("\r\n", "\n")
  const eol = text.includes("\r\n") ? "\r\n" : "\n"
  if (normalized.includes("\r") || (eol === "\r\n" && /(^|[^\r])\n/.test(text))) throw new Error(`${label}: mixed or unsupported line endings`)
  return { snapshot, text, eol, lines: normalized.split("\n") }
}
