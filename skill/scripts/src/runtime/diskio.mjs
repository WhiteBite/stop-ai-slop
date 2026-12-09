import { readOptionalStableFile, readStableFile } from "../ops/file-state/stable-file.mjs"

export function decodeText(buf) {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder("utf-16le").decode(buf.subarray(2))
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder("utf-16be").decode(buf.subarray(2))
  return buf.toString("utf8")
}
export function readDisk(filePath) {
  const snapshot = readOptionalStableFile(filePath, `source ${filePath}`)
  return snapshot === null ? null : decodeText(snapshot.bytes)
}
export function readScannableSnapshot(file) {
  const snapshot = readStableFile(file, `source ${file}`)
  const text = decodeText(snapshot.bytes)
  return { text: text.slice(0, 8192).includes("\u0000") ? null : text, bytes: snapshot.bytes.length, rawText: text }
}
export function readScannable(file) {
  return readScannableSnapshot(file).text
}
