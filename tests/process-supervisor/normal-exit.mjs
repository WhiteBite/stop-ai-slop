#!/usr/bin/env node
import assert from "node:assert/strict"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runCommand } from "../../skill/scripts/src/layers/verify/command-process.mjs"

if (process.platform === "win32") { console.log("process normal-exit cleanup: POSIX only; skipped"); process.exit(0) }
const root = mkdtempSync(join(tmpdir(), "slop-normal-cleanup-")), same = join(root, "same"), escaped = join(root, "escaped")
const quote = (s) => `'${s.replaceAll("'", "'\\''")}'`
try {
  const markerCode = (path) => `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(path)}, 'written'), 900)`
  writeFileSync(join(root, "leader.mjs"), `import {spawn} from 'node:child_process';\nspawn(process.execPath, ['-e', ${JSON.stringify(markerCode(same))}], {stdio:'ignore'}).unref();\nspawn(process.execPath, ['-e', ${JSON.stringify(markerCode(escaped))}], {stdio:'ignore', detached:true}).unref();\nprocess.stdout.write('done\\n');\n`)
  const result = await runCommand(`${quote(process.execPath)} leader.mjs`, root, { timeoutMs: 5000, maxOutputBytes: 4096, captureOutput: true, label: "test" })
  assert.equal(result.exitCode, 0); assert.equal(result.stdout, "done\n")
  await new Promise((resolve) => setTimeout(resolve, 1500))
  assert.equal(existsSync(same), false, "same-group descendant must not survive a normal exit")
  assert.equal(existsSync(escaped), true, "detached descendant demonstrates the documented boundary")
  console.log("process normal-exit cleanup: same-group child stopped, detached child remains outside guarantee")
} finally { rmSync(root, { recursive: true, force: true }) }
