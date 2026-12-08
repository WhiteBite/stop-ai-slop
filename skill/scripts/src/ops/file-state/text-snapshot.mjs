import { TextDecoder } from "node:util"
import { readOptionalStableFile } from "./stable-file.mjs"

export function decodeUtf8Strict(bytes) {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)
}

export function readOptionalUtf8File(path, label) {
  const snapshot = readOptionalStableFile(path, label)
  if (snapshot === null) return null
  let text
  try { text = decodeUtf8Strict(snapshot.bytes) }
  catch { throw new Error(`${label} is not valid UTF-8`) }
  return { snapshot, text }
}

export function readRequiredUtf8Text(path, label) {
  const input = readOptionalUtf8File(path, label)
  if (input === null) throw new Error(`${label} is missing`)
  if (input.text.includes("\0")) throw new Error(`${label} contains NUL`)
  return input.text
}
