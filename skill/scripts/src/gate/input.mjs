import { TextDecoder } from "node:util"

export const MAX_INPUT_BYTES = 4 * 1024 * 1024
export const INPUT_TIMEOUT_MS = 10000

export function decodeInput(bytes, label = "input") {
  let text
  try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) }
  catch { throw new Error(`${label} is not valid UTF-8`) }
  if (text.includes("\0")) throw new Error(`${label} contains NUL`)
  return text
}

export function readInputStream(stream, { maxBytes = MAX_INPUT_BYTES, timeoutMs = INPUT_TIMEOUT_MS } = {}) {
  if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_INPUT_BYTES || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > INPUT_TIMEOUT_MS) {
    throw new Error("invalid input limits")
  }
  return new Promise((resolve, reject) => {
    let size = 0, finished = false
    const chunks = []
    const timer = setTimeout(() => finish(new Error("stdin timed out")), timeoutMs)
    function finish(error, text) {
      if (finished) return
      finished = true
      clearTimeout(timer)
      stream.removeListener("data", onData); stream.removeListener("end", onEnd); stream.removeListener("error", onError)
      if (error) { stream.pause(); stream.destroy(); reject(error) }
      else resolve(text)
    }
    function onData(chunk) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += bytes.length
      if (size > maxBytes) return finish(new Error("stdin exceeds 4 MiB"))
      chunks.push(bytes)
    }
    function onEnd() {
      try { finish(null, decodeInput(Buffer.concat(chunks, size), "stdin")) } catch (error) { finish(error) }
    }
    function onError(error) { finish(new Error(`stdin read failed: ${error.message}`)) }
    stream.on("data", onData); stream.on("end", onEnd); stream.on("error", onError)
  })
}
