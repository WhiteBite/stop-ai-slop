#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
if (process.platform !== "linux") { console.log("symbol layout: Linux-only test skipped"); process.exit(0) }
const dir = mkdtempSync(join(tmpdir(), "slop-symbol-layout-"))
try {
  const script = resolve("tests/node-deflate/symbols.mjs")
  const run = (cmd, args) => spawnSync(cmd, args, { cwd: dir, encoding: "utf8", timeout: 30000 })
  for (const [name, symbol] of [["good", "slop_node_test"], ["bad", "unprefixed_test"]]) {
    writeFileSync(join(dir, `${name}.c`), `void ${symbol}(void) {}\n`)
    assert.equal(run("cc", ["-c", `${name}.c`, "-o", `${name}.o`]).status, 0)
    assert.equal(run("ar", ["rcs", `${name}.a`, `${name}.o`]).status, 0)
  }
  for (const layout of ["target/release/build/slop-prose-123/out", "target/release/build/slop-prose/123/out"]) {
    const out = join(dir, layout); mkdirSync(out, { recursive: true })
    for (const [file, status] of [["good.a", 0], ["bad.a", 1]]) {
      cpSync(join(dir, file), join(out, "libslop_node_deflate.a"))
      const r = run(process.execPath, [script])
      assert.equal(r.status, status, `${layout} ${file}: ${r.stderr}`)
      if (status) assert.match(r.stderr, /unprefixed_test/)
    }
    rmSync(join(dir, "target"), { recursive: true, force: true })
  }
  console.log("symbol layout: both Cargo layouts detect prefixed and foreign symbols")
} finally { rmSync(dir, { recursive: true, force: true }) }
