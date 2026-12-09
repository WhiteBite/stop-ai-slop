import { readOptionalStableFile, readStableFile } from "../ops/file-state/stable-file.mjs"

// Scan-degradation warnings mirrored into every output format; stderr emission stays for humans.
const scanWarningsList = []
const seenWarnings = new Set()

export function emitScanWarning(code, message, detail = undefined) {
  const key = `${code}\0${message}\0${detail ?? ''}`
  if (seenWarnings.has(key)) return
  seenWarnings.add(key)
  const entry = { code, message }
  if (detail !== undefined) entry.detail = detail
  scanWarningsList.push(entry)
  console.error(message)
}

export function scanWarnings() {
  return scanWarningsList.map((w) => ({ ...w }))
}

// Test hook: long-lived self-test processes scan many fixtures per key.
export function resetScanWarnings() {
  scanWarningsList.length = 0
  seenWarnings.clear()
}

export function decodeText(buf) {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder("utf-16le").decode(buf.subarray(2))
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder("utf-16be").decode(buf.subarray(2))
  return buf.toString("utf8")
}
export function readDisk(filePath) {
  const snapshot = readOptionalStableFile(filePath, `source ${filePath}`)
  return snapshot === null ? null : decodeText(snapshot.bytes)
}
export function isOversizeReadError(error) {
  return error instanceof Error && error.message.includes("exceeds 4 MiB")
}

// Oversized inputs degrade to a skipped file; scanFiles counts and warns instead of aborting.
export function readScannableSnapshot(file) {
  let snapshot
  try {
    snapshot = readStableFile(file, `source ${file}`)
  } catch (error) {
    if (isOversizeReadError(error)) return { text: null, bytes: 0, rawText: null, skipped: "oversize" }
    throw error
  }
  const text = decodeText(snapshot.bytes)
  const binary = text.slice(0, 8192).includes("\u0000")
  return { text: binary ? null : text, bytes: snapshot.bytes.length, rawText: text, skipped: binary ? "nul" : null }
}
export function readScannable(file) {
  return readScannableSnapshot(file).text
}
