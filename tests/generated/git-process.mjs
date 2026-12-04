#!/usr/bin/env node
import assert from "node:assert/strict"
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join, resolve } from "node:path"
import { spawnSync } from "node:child_process"

if (process.platform === "win32") {
  console.log("git-process: POSIX executable timeout test skipped on Windows")
} else {
  const root = mkdtempSync(join(tmpdir(), "slop-git-process-")), bin = join(root, "git"), modulePath = resolve("skill/scripts/src/runtime/git.mjs")
  const script = `import { gitListedFiles, gitToplevel } from ${JSON.stringify(new URL(`file://${modulePath}`).href)};
    const f = process.argv[1] === 'root' ? gitToplevel : gitListedFiles;
    try { f(process.cwd()); process.exit(3) } catch (error) { console.error(error.message) }`
  const env = { ...process.env, PATH: root + delimiter + process.env.PATH }
  const run = (mode) => spawnSync(process.execPath, ["--input-type=module", "-e", script, mode], { cwd: root, env, encoding: "utf8", timeout: 15000 })
  try {
    writeFileSync(bin, "#!/bin/sh\nexec sleep 60\n"); chmodSync(bin, 0o755)
    const start = Date.now(), timed = run("root")
    assert.equal(timed.error, undefined, timed.error?.message); assert.equal(timed.status, 0, timed.stderr)
    assert.match(timed.stderr, /git rev-parse failed/i); assert.ok(Date.now() - start < 14000)
    writeFileSync(bin, "#!/bin/sh\necho 'unexpected failure' >&2\nexit 1\n"); chmodSync(bin, 0o755)
    for (const mode of ["root", "list"]) {
      const failed = run(mode); assert.equal(failed.status, 0, failed.stderr); assert.match(failed.stderr, /unexpected failure/)
    }
    console.log("git-process: hung child killed and unexpected failures do not fall back")
  } finally { rmSync(root, { recursive: true, force: true }) }
}
