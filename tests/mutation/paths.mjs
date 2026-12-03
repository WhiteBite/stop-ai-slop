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
  await assert.rejects(() => runMutationTest([outside], root, { testCmd: "exit 0" }), /outside workspace/)
  const out = spawnSync(process.execPath, [cli, "--mutate", "--test-cmd", "exit 0", outside], { cwd: root, encoding: "utf8" })
  assert.equal(out.status, 2); assert.match(out.stderr, /outside workspace/)
  const selection = new Map([["../outside.js", [{ lineNo: 1, text: "const x = 1 === 1;" }]]])
  await assert.rejects(() => runMutationTest([], root, { testCmd: "exit 0", selection }), /outside workspace/)
  if (process.platform !== "win32") {
    symlinkSync(outside, join(root, "link.js"))
    await assert.rejects(() => runMutationTest(["link.js"], root, { testCmd: "exit 0" }), /symlink/)
    rmSync(join(root, "link.js"))
    symlinkSync(dir, join(root, "linked"), "dir")
    await assert.rejects(() => runMutationTest(["linked/outside.js"], root, { testCmd: "exit 0" }), /symlink/)
    await assert.rejects(() => runMutationTest(["linked"], root, { testCmd: "exit 0" }), /symlink/)
    rmSync(join(root, "linked"))
    // Simulate a baseline changing the selected file inside the temporary copy.
    const script = `import {unlinkSync,symlinkSync} from 'node:fs'; unlinkSync('app.js'); symlinkSync(${JSON.stringify(outside)}, 'app.js');`
    writeFileSync(join(root, "baseline.mjs"), script)
    const cmd = `exec ${JSON.stringify(process.execPath)} baseline.mjs`
    assert.equal((await runMutationTest(["app.js"], root, { testCmd: cmd })).survived, 1)
    writeFileSync(join(root, "baseline.mjs"), `import {readFileSync,unlinkSync,symlinkSync} from 'node:fs'; if (readFileSync('app.js', 'utf8').includes('!==')) { unlinkSync('app.js'); symlinkSync(${JSON.stringify(outside)}, 'app.js'); }`)
    assert.equal((await runMutationTest(["app.js"], root, { testCmd: cmd })).survived, 1)
    assert.equal(readFileSync(outside, "utf8"), source)
    assert.equal(readFileSync(join(root, "app.js"), "utf8"), source)
  }
  console.log("Node mutation: external and symlinked selected paths refused; commands cannot contaminate later copies")
} finally { rmSync(dir, { recursive: true, force: true }) }
