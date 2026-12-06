import { mkdirSync } from "node:fs"
import { dirname } from "node:path"
import { assertNoSymlinkComponents } from "../../../vendor/harness-kit/src/atomic.mjs"
import { readOptionalUtf8File } from "./text-snapshot.mjs"
import { writeStableFile } from "./stable-file.mjs"

export function readAuxText(path, label) {
  const input = readOptionalUtf8File(path, label)
  if (input?.text.includes("\0")) throw new Error(`${label} contains NUL`)
  return input
}
export function writeAuxText(path, input, text, label, createMode = 0o600) {
  assertNoSymlinkComponents(path)
  const mode = input ? Number(input.snapshot.info.mode & 0o7777n) : createMode & ~process.umask()
  mkdirSync(dirname(path), { recursive: true })
  writeStableFile(path, input?.snapshot ?? null, text, label, mode)
}
