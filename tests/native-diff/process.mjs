#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
if (process.platform !== "linux") { console.log("native Git process test: Linux only"); process.exit(0) }
const bin = resolve(process.argv[2] ?? "target/release/stop-ai-slop")
const dir = mkdtempSync(join(tmpdir(), "native-diff-process-")), mock = join(dir, "bin"), patch = join(dir, "patch"), stats = join(dir, "stats"), names = join(dir, "names"), tree = join(dir, "tree"), marker = join(dir, "patch-ran")
mkdirSync(mock)
writeFileSync(join(mock, "git"), `#!/bin/sh
emit_patch() {
  printf x > "$FAKE_MARKER"
  if [ "$FAKE_LARGE" = 1 ]; then /usr/bin/head -c 70000000 /dev/zero; else /bin/cat "$FAKE_PATCH"; fi
}
case " $* " in
  *" --git-path "*) printf '.git/info/attributes\\n';;
  *" --show-toplevel "*) printf '%s\\n' "$PWD";;
  *" --is-inside-work-tree "*) printf 'true\\n';;
  *" --verify "*) printf '0000000000000000000000000000000000000000\\n';;
  *" --unmerged "*) :;;
  *" ls-files --cached "*) /bin/cat "$FAKE_NAMES";;
  *" ls-tree "*) /bin/cat "$FAKE_TREE";;
  *" --name-only "*) :;;
  *" --numstat "*) /bin/cat "$FAKE_STATS";;
  *" -U0 "*) emit_patch;;
  *) exit 1;;
esac
`, { mode: 0o755 })
const env = { ...process.env, PATH: mock, STOP_AI_SLOP_LANG: "en", FAKE_PATCH: patch, FAKE_STATS: stats, FAKE_NAMES: names, FAKE_TREE: tree, FAKE_MARKER: marker }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
function run(args, extra = {}) {
  const r = spawnSync(bin, args, { cwd: dir, env: { ...env, ...extra }, encoding: "utf8", timeout: 30000, maxBuffer: 1024 * 1024 })
  assert.equal(r.error, undefined, r.error?.message); assert.equal(r.signal, null); return r
}
try {
  writeFileSync(names, ""); writeFileSync(tree, "")
  for (const data of [Buffer.from("unterminated"), Buffer.from([255, 0]), Buffer.from("../escape.ts\0"), Buffer.from("a\0\0b\0"), Buffer.from("x/".repeat(129) + "a.ts\0"), Buffer.from("x\0".repeat(100001)), Buffer.from(Array.from({length:10001}, (_, i) => `dir-${i}/a.js\0`).join(""))]) {
    writeFileSync(names, data); rmSync(marker, { force: true })
    const rejected = run(["--diff", "HEAD"])
    assert.equal(rejected.status, 2, rejected.stderr)
    assert.equal((await import("node:fs")).existsSync(marker), false, "unsafe name list must fail before content diff")
  }
  writeFileSync(names, ""); writeFileSync(tree, "../old.ts\0"); rmSync(marker, { force: true })
  assert.equal(run(["--diff", "HEAD"]).status, 2)
  assert.equal((await import("node:fs")).existsSync(marker), false, "unsafe tree must fail before content diff")
  writeFileSync(tree, "")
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
