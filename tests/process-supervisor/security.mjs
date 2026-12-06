#!/usr/bin/env node
import assert from "node:assert/strict"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { runCommand } from "../../skill/scripts/src/layers/verify/command-process.mjs"
const root = mkdtempSync(join(tmpdir(), "slop-supervisor-security-")), wait = (ms) => new Promise((resolve) => setTimeout(resolve,ms))
const quote = (s) => `'${s.replaceAll("'", "'\\''")}'`
try {
  if (process.platform !== "win32") {
    for (const mode of ["timeout", "overflow"]) {
      const marker = join(root,mode)
      const child = `setTimeout(() => process.stdout.write('x'.repeat(1024)), 350); setTimeout(() => require('fs').writeFileSync(${JSON.stringify(marker)}, 'late'), 1500)`
      const shell = `${quote(process.execPath)} -e ${quote(child)} & exit 0`
      const opts = {timeoutMs:mode === "timeout" ? 200 : 3000, maxOutputBytes:64, captureOutput:true, label:"test"}
      await assert.rejects(() => runCommand(shell,root,opts), mode === "timeout" ? /timed out/ : /output limit exceeded/)
      await wait(1700); assert.equal(existsSync(marker),false,`${mode}: descendant wrote after shell exit`)
    }
  }
  console.log("process supervisor: post-shell-exit deadline and overflow cleanup passed (POSIX)")
} finally {rmSync(root,{recursive:true,force:true})}
