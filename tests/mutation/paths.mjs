#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { runMutationTest } from "../../skill/scripts/src/layers/verify/mutate.mjs"

const dir = mkdtempSync(join(tmpdir(), "slop-mutation-paths-"))
const root = join(dir, "project")
const outside = join(dir, "outside.js")
const cli = fileURLToPath(new URL("../../skill/scripts/scan.mjs", import.meta.url))
const source = "const x = 1 === 1;\n"
mkdirSync(root)
try {
  writeFileSync(outside, source)
  writeFileSync(join(root, "app.js"), source)
  assert.throws(() => runMutationTest([outside], root, { testCmd: "exit 0" }), /outside workspace/)
  const out = spawnSync(process.execPath, [cli, "--mutate", "--test-cmd", "exit 0", outside], { cwd: root, encoding: "utf8" })
  assert.equal(out.status, 2); assert.match(out.stderr, /outside workspace/)
  const diffText = "diff --git a/../outside.js b/../outside.js\n--- a/../outside.js\n+++ b/../outside.js\n@@ -0,0 +1 @@\n+const x = 1 === 1;\n"
  assert.throws(() => runMutationTest([], root, { testCmd: "exit 0", diffText }), /outside workspace/)
  if (process.platform !== "win32") {
    symlinkSync(outside, join(root, "link.js"))
    assert.throws(() => runMutationTest(["link.js"], root, { testCmd: "exit 0" }), /symlink/)
    rmSync(join(root, "link.js"))
    symlinkSync(dir, join(root, "linked"), "dir")
    assert.throws(() => runMutationTest(["linked/outside.js"], root, { testCmd: "exit 0" }), /symlink/)
    assert.throws(() => runMutationTest(["linked"], root, { testCmd: "exit 0" }), /symlink/)
    rmSync(join(root, "linked"))
    // Simulate a baseline changing the selected file inside the temporary copy.
    const script = `import {unlinkSync,symlinkSync} from 'node:fs'; unlinkSync('app.js'); symlinkSync(${JSON.stringify(outside)}, 'app.js');`
    writeFileSync(join(root, "baseline.mjs"), script)
    const cmd = `exec ${JSON.stringify(process.execPath)} baseline.mjs`
    assert.throws(() => runMutationTest(["app.js"], root, { testCmd: cmd }), /symlink/)
    writeFileSync(join(root, "baseline.mjs"), `import {readFileSync,unlinkSync,symlinkSync} from 'node:fs'; if (readFileSync('app.js', 'utf8').includes('!==')) { unlinkSync('app.js'); symlinkSync(${JSON.stringify(outside)}, 'app.js'); }`)
    assert.throws(() => runMutationTest(["app.js"], root, { testCmd: cmd }), /symlink/)
    assert.equal(readFileSync(outside, "utf8"), source)
    assert.equal(readFileSync(join(root, "app.js"), "utf8"), source)
  }
  console.log("Node mutation: external and symlinked selected paths refused; copied target checked after commands")
} finally { rmSync(dir, { recursive: true, force: true }) }
