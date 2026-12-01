import { spawnSync } from "node:child_process"
import { cpSync, mkdtempSync, rmSync, writeFileSync, appendFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
const dir = mkdtempSync(join(tmpdir(), "slop-zlib-integrity-"))
const root = join(dir, "zlib")
const check = resolve("skill/scripts/rust/check-node-zlib.mjs")
function run() {
  const result = spawnSync(process.execPath, [check, root], { encoding: "utf8" })
  if (result.error) throw result.error
  return result
}
try {
  cpSync(resolve("crates/slop-prose/vendor/node-zlib"), root, { recursive: true })
  if (run().status !== 0) throw new Error("untouched copy rejected")
  appendFileSync(join(root, "deflate.c"), "\n/* modified */\n")
  if (run().status === 0) throw new Error("changed source accepted")
  cpSync(resolve("crates/slop-prose/vendor/node-zlib/deflate.c"), join(root, "deflate.c"))
  writeFileSync(join(root, "unexpected.c"), "")
  if (run().status === 0) throw new Error("extra source accepted")
  rmSync(join(root, "unexpected.c"))
  rmSync(join(root, "zlib.h"))
  if (run().status === 0) throw new Error("missing source accepted")
  console.log("node-zlib integrity: source change, addition and deletion rejected")
} finally { rmSync(dir, { recursive: true, force: true }) }
