#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
if (process.platform !== "linux") { console.log("native Git process test: Linux only"); process.exit(0) }
const bin = resolve(process.argv[2] ?? "target/release/stop-ai-slop")
const dir = mkdtempSync(join(tmpdir(), "native-diff-process-")), mock = join(dir, "bin"), patch = join(dir, "patch"), stats = join(dir, "stats")
mkdirSync(mock)
writeFileSync(join(mock, "git"), `#!/bin/sh
case " $* " in
  *" --show-toplevel "*) printf '%s\\n' "$PWD";;
  *" --is-inside-work-tree "*) printf 'true\\n';;
  *" --verify "*) printf '0000000000000000000000000000000000000000\\n';;
  *" --unmerged "*) :;;
  *" --numstat "*) /bin/cat "$FAKE_STATS";;
  *" -U0 "*) if [ "$FAKE_LARGE" = 1 ]; then /usr/bin/head -c 70000000 /dev/zero; else /bin/cat "$FAKE_PATCH"; fi;;
  *) exit 1;;
esac
`, { mode: 0o755 })
const env = { ...process.env, PATH: mock, STOP_AI_SLOP_LANG: "en", FAKE_PATCH: patch, FAKE_STATS: stats }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
function run(args, extra = {}) {
  const r = spawnSync(bin, args, { cwd: dir, env: { ...env, ...extra }, encoding: "utf8", timeout: 30000, maxBuffer: 1024 * 1024 })
  assert.equal(r.error, undefined, r.error?.message); assert.equal(r.signal, null); return r
}
try {
  writeFileSync(stats, "1\t1\ta.ts\0")
  for (const header of ['b/../escape.ts', '"b/\\377.ts"', '"b/\\q.ts"', 'b//a.ts', '/absolute.ts']) {
    writeFileSync(patch, `diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ ${header}\n@@ -1 +1 @@\n-old\n+new\n`)
    for (const mode of [[], ["--integrity"], ["--harness"], ["--mutation-plan"]]) {
      const r = run([...mode, "--diff", "HEAD"]); assert.equal(r.status, 2, `${header}: ${r.stdout} ${r.stderr}`)
    }
  }
  writeFileSync(patch, Buffer.from([0xff])); assert.equal(run(["--diff", "HEAD"]).status, 2)
  writeFileSync(patch, ""); writeFileSync(stats, "1\t1\ta.ts")
  assert.match(run(["--diff", "HEAD"]).stderr, /incomplete Git diff numstat/)
  const huge = run(["--diff", "HEAD"], { FAKE_LARGE: "1" })
  assert.equal(huge.status, 2); assert.match(huge.stderr, /stdout exceeds limit/)
  console.log("native Git process: malformed paths, invalid UTF-8, truncated stats and output cap fail closed")
} finally { rmSync(dir, { recursive: true, force: true }) }
