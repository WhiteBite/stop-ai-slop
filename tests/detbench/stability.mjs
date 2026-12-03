#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { loadDetBenchCorpus } from "../../skill/scripts/src/ops/detbench.mjs"

const dir = mkdtempSync(join(tmpdir(), "slop-detbench-stability-"))
const modulePath = fileURLToPath(new URL("../../skill/scripts/src/ops/detbench.mjs", import.meta.url))
const cli = resolve("skill/scripts/scan.mjs")
const data = JSON.stringify([{ file: "x.ts", rule: "multi-line-comment", lines: ["// one", "// two"] }])
try {
  const regular = join(dir, "regular.json"); writeFileSync(regular, data)
  assert.equal(loadDetBenchCorpus(regular).corpus.length, 1)
  assert.deepEqual(loadDetBenchCorpus(join(dir, "missing")), { corpus: null, missing: true })
  if (process.platform !== "win32") {
    const link = join(dir, "link.json"); symlinkSync(regular, link)
    assert.equal(loadDetBenchCorpus(link).corpus.length, 1, "stable symlink corpora remain supported")
    const fifo = join(dir, "static.fifo")
    const made = spawnSync("mkfifo", [fifo], { timeout: 5000 })
    if (made.status === 0) {
      const run = spawnSync(process.execPath, [cli, "--detbench"], { cwd: dir, env: { ...process.env, STOP_AI_SLOP_DETBENCH: fifo }, encoding: "utf8", timeout: 5000 })
      assert.equal(run.error, undefined, run.error?.message); assert.equal(run.status, 2)
    }
  }
  const simulate = `
    const fs = require('node:fs'), {syncBuiltinESMExports} = require('node:module');
    const [path, mode, modulePath, other] = process.argv.slice(1);
    const open = fs.openSync, read = fs.readSync;
    let observedFd = null, triggered = false;
    fs.openSync = function(name, ...args) {
      if (name === path && !triggered && ['disappear', 'before', 'symlink', 'fifo'].includes(mode)) {
        triggered = true;
        fs.unlinkSync(path);
        if (mode === 'before') fs.writeFileSync(path, fs.readFileSync(other));
        if (mode === 'symlink') fs.symlinkSync(other, path);
        if (mode === 'fifo') {
          const made = require('node:child_process').spawnSync('mkfifo', [path], {timeout: 5000});
          if (made.status !== 0) throw new Error('mkfifo failed');
        }
      }
      const fd = open.call(this, name, ...args);
      if (name === path) observedFd = fd;
      return fd;
    };
    fs.readSync = function(fd, ...args) {
      const count = read.call(this, fd, ...args);
      if (fd === observedFd && !triggered && ['grow', 'modify', 'after'].includes(mode)) {
        triggered = true;
        if (mode === 'grow') fs.appendFileSync(path, ' ');
        if (mode === 'modify') { fs.writeFileSync(path, fs.readFileSync(other)); fs.utimesSync(path, 1, 1); }
        if (mode === 'after') { fs.renameSync(path, path + '.old'); fs.writeFileSync(path, fs.readFileSync(other)); }
      }
      return count;
    };
    syncBuiltinESMExports();
    import(require('node:url').pathToFileURL(modulePath).href).then(({loadDetBenchCorpus}) => {
      const result = loadDetBenchCorpus(path);
      if (!triggered || result.corpus !== null || result.missing !== false) { console.error(result); process.exit(1); }
    });`
  const modes = process.platform === "win32" ? ["disappear", "before", "grow", "modify"] : ["disappear", "before", "grow", "modify", "after", "symlink", "fifo"]
  const other = join(dir, "other.json"); writeFileSync(other, data)
  for (const mode of modes) {
    const testDir = join(dir, mode); mkdirSync(testDir)
    const path = join(testDir, "corpus.json"); writeFileSync(path, data)
    const result = spawnSync(process.execPath, ["-e", simulate, path, mode, modulePath, other], { encoding: "utf8", timeout: 5000 })
    assert.equal(result.error, undefined, `${mode}: ${result.error?.message}`)
    assert.equal(result.signal, null, `${mode}: ${result.stderr}`)
    assert.equal(result.status, 0, `${mode}: ${result.stderr}`)
    assert.equal(readFileSync(other, "utf8"), data)
  }
  console.log(`detbench stability: valid symlinks and ${modes.length} simulated path/file changes checked`)
} finally { rmSync(dir, { recursive: true, force: true }) }
