import { join } from "node:path"
import { readBaselineSnapshot } from "../../baseline.mjs"
import { assertSnapshot, modeOf, writeStableFile } from "./stable-file.mjs"

const LABEL = "stop-ai-slop.baseline.txt"

export function readBaselineForWrite(root, { resetMalformed = false } = {}) {
  return readBaselineSnapshot(root, { allowMalformed: resetMalformed })
}

export function commitBaseline(root, snapshot, text) {
  const path = join(root, LABEL)
  if (snapshot && snapshot.bytes.equals(Buffer.from(text, "utf8"))) {
    assertSnapshot(path, snapshot, LABEL)
    return
  }
  const mode = snapshot ? modeOf(snapshot) : 0o666 & ~process.umask()
  writeStableFile(path, snapshot, text, LABEL, mode)
}
