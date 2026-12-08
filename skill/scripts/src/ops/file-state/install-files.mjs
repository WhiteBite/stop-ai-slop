import { existsSync, mkdirSync, rmSync } from "node:fs"
import { dirname, join } from "node:path"
import { TextDecoder } from "node:util"
import { assertNoSymlinkComponents } from "../../../vendor/harness-kit/src/atomic.mjs"
import { MAX_INSTALL_BYTES, readOptionalStableFile, readStableFile, sweepStaleTemps, writeStableFile, writeStableFileBytes } from "./stable-file.mjs"

export function readInstallText(root, rel) {
  const snapshot = readOptionalStableFile(join(root, rel), rel)
  if (snapshot === null) return { snapshot: null, raw: null }
  try { return { snapshot, raw: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(snapshot.bytes) } }
  catch { return { snapshot, raw: null } }
}

export function planInstallWrite(rel, snapshot, text, message) {
  if (Buffer.byteLength(text, "utf8") > MAX_INSTALL_BYTES) throw new Error(`updated ${rel} exceeds 4 MiB`)
  if (snapshot && (snapshot.info.mode & 0o222n) === 0n) throw new Error(`${rel} is read-only`)
  const mode = snapshot ? Number(snapshot.info.mode & 0o7777n) : 0o666 & ~process.umask()
  return { rel, snapshot, text, mode, message }
}

// expect pins the bytes the delete decision was made on; a file changed since then is kept, not removed.
export function planInstallDelete(rel, snapshot, expect, message) {
  return { rel, action: "delete", snapshot, expect, mode: Number(snapshot.info.mode & 0o7777n), message }
}

function restorePlan(root, plan) {
  const file = join(root, plan.rel)
  const written = Buffer.from(plan.text, "utf8")
  if (plan.snapshot === null) {
    if (!existsSync(file)) return true
    const current = readStableFile(file, plan.rel)
    if (!current.bytes.equals(written)) return false
    rmSync(file)
    return true
  }
  const current = readStableFile(file, plan.rel)
  if (!current.bytes.equals(written)) return false
  writeStableFileBytes(file, current, plan.snapshot.bytes, plan.rel, Number(plan.snapshot.info.mode & 0o7777n))
  return true
}

function restoreDeleted(root, plan) {
  const file = join(root, plan.rel)
  if (existsSync(file)) return false
  writeStableFileBytes(file, null, plan.expect, plan.rel, plan.mode)
  return true
}

function applyDelete(root, plan) {
  const file = join(root, plan.rel)
  assertNoSymlinkComponents(file)
  let current
  try { current = readStableFile(file, plan.rel) } catch (error) {
    if (error?.code === "ENOENT") return "gone"
    throw error
  }
  if (!current.bytes.equals(plan.expect)) return "changed"
  rmSync(file)
  return "deleted"
}

// Rollback is best-effort: files changed by others after our write are left alone.
export function applyInstallPlans(root, plans) {
  const dirs = [...new Set(plans.map((plan) => dirname(join(root, plan.rel))))]
  for (const dir of dirs) sweepStaleTemps(dir)
  const applied = []
  try {
    for (const plan of plans) {
      if (plan.action === "delete") {
        const outcome = applyDelete(root, plan)
        if (outcome === "deleted") applied.push(plan)
        console.log(`slop-gate: ${plan.rel} — ${outcome === "deleted" ? plan.message : outcome === "gone" ? "уже отсутствует" : "изменён после чтения, сохранён"}`)
        continue
      }
      if (plan.text !== undefined) {
        const file = join(root, plan.rel)
        assertNoSymlinkComponents(file)
        mkdirSync(dirname(file), { recursive: true })
        writeStableFile(file, plan.snapshot, plan.text, plan.rel, plan.mode)
        applied.push(plan)
      }
      console.log(`slop-gate: ${plan.rel} — ${plan.message}`)
    }
  } catch (error) {
    const unrestored = []
    for (const plan of applied.reverse()) {
      try {
        const ok = plan.action === "delete" ? restoreDeleted(root, plan) : restorePlan(root, plan)
        if (!ok) unrestored.push(plan.rel)
      } catch { unrestored.push(plan.rel) }
    }
    const detail = unrestored.length ? `; rollback incomplete, left as installed: ${unrestored.join(", ")}` : "; rolled back"
    throw new Error(`${error instanceof Error ? error.message : String(error)}${detail}`)
  }
}
