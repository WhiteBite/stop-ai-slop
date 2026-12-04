import { join } from "node:path"
import { TextDecoder } from "node:util"
import { parseBaselineText } from "../../baseline.mjs"
import { assertSnapshot, readOptionalStableFile, writeStableFile } from "./stable-file.mjs"

const LABEL = "stop-ai-slop.baseline.txt"

export function readBaselineForWrite(root) {
  const snapshot = readOptionalStableFile(join(root, LABEL), LABEL)
  if (!snapshot) return { snapshot: null, baseline: parseBaselineText("") }
  let text
  try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(snapshot.bytes) }
  catch { throw new Error(`${LABEL} is not valid UTF-8`) }
  if (text.includes("\0")) throw new Error(`${LABEL} contains NUL`)
  return { snapshot, baseline: parseBaselineText(text) }
}

export function commitBaseline(root, snapshot, text) {
  const path = join(root, LABEL)
  if (snapshot && snapshot.bytes.equals(Buffer.from(text, "utf8"))) {
    assertSnapshot(path, snapshot, LABEL)
    return
  }
  const mode = snapshot ? Number(snapshot.info.mode & 0o7777n) : 0o666 & ~process.umask()
  writeStableFile(path, snapshot, text, LABEL, mode)
}
