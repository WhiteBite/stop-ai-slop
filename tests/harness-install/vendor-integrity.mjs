import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { verifyVendor } from "../../skill/scripts/selftest/checks/vendor-kit.mjs"

const dir = mkdtempSync(join(tmpdir(), "slop-vendor-test-"))
try {
  const root = join(dir, "kit")
  cpSync(resolve("skill/scripts/vendor/harness-kit"), root, { recursive: true })
  const assert = (ok, detail) => { if (!ok) throw new Error(detail) }
  assert(verifyVendor(root).length === 0, "pristine kit was rejected")
  const lockPath = join(root, "harness-kit.lock")
  const lock = readFileSync(lockPath, "utf8")
  const invalid = JSON.parse(lock)
  invalid.files["registry/harnesses.json"] = "0".repeat(64)
  writeFileSync(lockPath, JSON.stringify(invalid))
  assert(verifyVendor(root).some((p) => p.includes("хеши")), "altered lock hash was accepted")
  writeFileSync(lockPath, lock)
  const extra = join(root, "src", "not-in-manifest.mjs")
  writeFileSync(extra, "export {}\n")
  assert(verifyVendor(root).some((p) => p.includes("вне manifest")), "extra source was accepted")
  rmSync(extra)
  const source = join(root, "src", "drift.mjs")
  writeFileSync(source, readFileSync(source, "utf8") + "\n")
  assert(verifyVendor(root).some((p) => p.includes("sha256")), "modified source was accepted")
  console.log("harness vendor: lock, extra file and source tampering rejected")
} finally { rmSync(dir, { recursive: true, force: true }) }
