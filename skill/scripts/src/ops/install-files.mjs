import { mkdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { TextDecoder } from "node:util"
import { assertNoSymlinkComponents } from "../../vendor/harness-kit/src/atomic.mjs"
import { MAX_INSTALL_BYTES, readStableFile, writeStableFile } from "./stable-file.mjs"

export function readInstallText(root, rel) {
  let snapshot
  try { snapshot = readStableFile(join(root, rel), rel) } catch (error) {
    if (error?.code === "ENOENT") return { snapshot: null, raw: null }
    throw error
  }
  try { return { snapshot, raw: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(snapshot.bytes) } }
  catch { return { snapshot, raw: null } }
}

export function planInstallWrite(rel, snapshot, text, message) {
  if (Buffer.byteLength(text, "utf8") > MAX_INSTALL_BYTES) throw new Error(`updated ${rel} exceeds 4 MiB`)
  if (snapshot && (snapshot.info.mode & 0o222n) === 0n) throw new Error(`${rel} is read-only`)
  const mode = snapshot ? Number(snapshot.info.mode & 0o7777n) : 0o666 & ~process.umask()
  return { rel, snapshot, text, mode, message }
}

export function applyInstallPlans(root, plans) {
  for (const plan of plans) {
    if (plan.text !== undefined) {
      const file = join(root, plan.rel)
      assertNoSymlinkComponents(file)
      mkdirSync(dirname(file), { recursive: true })
      writeStableFile(file, plan.snapshot, plan.text, plan.rel, plan.mode)
    }
    console.log(`slop-gate: ${plan.rel} — ${plan.message}`)
  }
}
