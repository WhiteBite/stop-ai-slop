#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { linkSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

const parent = mkdtempSync(join(tmpdir(), "slop-doctor-aux-")), cli = resolve("skill/scripts/scan.mjs")
function project(name) { const base = join(parent, name), root = join(base, "root"), home = join(base, "home"); mkdirSync(root, { recursive: true }); mkdirSync(home); return { root, home } }
function put(path, content) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content) }
function run(p) { return spawnSync(process.execPath, [cli, "--doctor"], { cwd: p.root, env: { ...process.env, HOME: p.home, USERPROFILE: p.home, STOP_AI_SLOP_LANG: "en" }, encoding: "utf8", timeout: 30000 }) }
function bad(p, pattern) { const result = run(p); assert.equal(result.error, undefined, result.error?.message); assert.equal(result.status, 1, result.stdout + result.stderr); assert.match(result.stdout, pattern) }
try {
  const healthy = project("healthy"), config = join(healthy.root, ".stop-ai-slop.yaml"), baseline = join(healthy.root, "stop-ai-slop.baseline.txt")
  const plugin = join(healthy.home, ".config/opencode/plugins/first.ts")
  put(config, "maxCommentLength: 120\n"); put(baseline, "# baseline\nfp:abc\n"); put(plugin, "import './comment-gate.ts'\n")
  const before = [config, baseline, plugin].map((p) => readFileSync(p))
  let result = run(healthy); assert.equal(result.status, 0, result.stdout); assert.match(result.stdout, /yaml is valid/); assert.match(result.stdout, /baseline: 1 entries/); assert.match(result.stdout, /OpenCode plugin: first.ts/)
  assert.deepEqual([config, baseline, plugin].map((p) => readFileSync(p)), before)
  for (const [i, rel] of [".stop-ai-slop.yaml", "stop-ai-slop.baseline.txt"].entries()) {
    const label = i === 0 ? /yaml: .*exceeds 4 MiB/ : /baseline: cannot safely read.*exceeds 4 MiB/
    const large = project(`large-${i}`), file = join(large.root, rel); put(file, "x".repeat(4 * 1024 * 1024 + 1)); bad(large, label); assert.equal(readFileSync(file).length, 4 * 1024 * 1024 + 1)
    const invalid = project(`invalid-${i}`), invalidFile = join(invalid.root, rel), bytes = Buffer.from([0x61, 0xff, 0x0a]); put(invalidFile, bytes)
    bad(invalid, i === 0 ? /yaml: .*UTF-8/ : /baseline: cannot safely read.*UTF-8/); assert.deepEqual(readFileSync(invalidFile), bytes)
    const boundary = project(`boundary-${i}`), boundaryFile = join(boundary.root, rel); put(boundaryFile, "#".repeat(4 * 1024 * 1024)); assert.equal(run(boundary).status, 0)
    if (process.platform !== "win32") for (const kind of ["fifo", "symlink", "hardlink", "directory"]) {
      const p = project(`type-${i}-${kind}`), path = join(p.root, rel), outside = join(p.root, "outside"); writeFileSync(outside, "outside")
      if (kind === "fifo") assert.equal(spawnSync("mkfifo", [path]).status, 0)
      else if (kind === "symlink") symlinkSync(outside, path)
      else if (kind === "hardlink") linkSync(outside, path)
      else mkdirSync(path)
      bad(p, i === 0 ? /yaml:/ : /baseline: cannot safely read/); assert.equal(readFileSync(outside, "utf8"), "outside")
    }
  }
  const tooBig = project("plugin-big"), tooBigFile = join(tooBig.home, ".config/opencode/plugins/big.ts")
  put(tooBigFile, "x".repeat(4 * 1024 * 1024 + 1)); bad(tooBig, /OpenCode plugin: cannot safely check.*exceeds 4 MiB/)
  const invalidPlugin = project("plugin-invalid"), invalidPluginFile = join(invalidPlugin.home, ".config/opencode/plugins/bad.ts")
  const invalidBytes = Buffer.from([0xff]); put(invalidPluginFile, invalidBytes); bad(invalidPlugin, /OpenCode plugin: cannot safely check.*UTF-8/); assert.deepEqual(readFileSync(invalidPluginFile), invalidBytes)
  const count = project("plugin-count"), dir = join(count.home, ".config/opencode/plugins"); mkdirSync(dir, { recursive: true })
  for (let i = 0; i < 257; i++) writeFileSync(join(dir, `${i}.ts`), "no match")
  bad(count, /OpenCode plugin: cannot safely check.*256 script files/)
  const entries = project("plugin-entries"), entriesDir = join(entries.home, ".config/opencode/plugins"); mkdirSync(entriesDir, { recursive: true })
  for (let i = 0; i < 5001; i++) writeFileSync(join(entriesDir, `${i}.txt`), "")
  bad(entries, /OpenCode plugin: cannot safely check.*5000 entries/)
  const volume = project("plugin-volume"), volumeDir = join(volume.home, ".config/opencode/plugins"); mkdirSync(volumeDir, { recursive: true })
  const chunk = Buffer.alloc(4 * 1024 * 1024, 0x78)
  for (let i = 0; i < 8; i++) writeFileSync(join(volumeDir, `${i}.ts`), chunk)
  assert.equal(run(volume).status, 0)
  writeFileSync(join(volumeDir, "8.ts"), "x"); bad(volume, /OpenCode plugin: cannot safely check.*32 MiB total/)
  if (process.platform !== "win32") {
    const p = project("plugin-symlink-dir"), outside = join(parent, "outside"); mkdirSync(outside)
    const pluginDir = join(p.home, ".config/opencode/plugins"); mkdirSync(dirname(pluginDir), { recursive: true }); symlinkSync(outside, pluginDir)
    bad(p, /OpenCode plugin: cannot safely check.*symlink/)
    const special = project("plugin-special"), specialDir = join(special.home, ".config/opencode/plugins"); mkdirSync(specialDir, { recursive: true })
    assert.equal(spawnSync("mkfifo", [join(specialDir, "fifo.ts")]).status, 0)
    const ok = run(special); assert.equal(ok.error, undefined, ok.error?.message); assert.equal(ok.status, 0); assert.match(ok.stdout, /comment-gate.ts not found/)
    const linked = project("plugin-hardlink"), linkedDir = join(linked.home, ".config/opencode/plugins"); mkdirSync(linkedDir, { recursive: true })
    const outsideFile = join(linked.root, "outside"); writeFileSync(outsideFile, "comment-gate.ts"); linkSync(outsideFile, join(linkedDir, "linked.ts"))
    bad(linked, /OpenCode plugin: cannot safely check.*single-link/); assert.equal(readFileSync(outsideFile, "utf8"), "comment-gate.ts")
    const injection = `
      const fs = require('node:fs'), open = fs.openSync, rename = fs.renameSync;
      const [modulePath, target, kind] = process.argv.slice(1); let triggered = false;
      fs.openSync = function(p, ...args) {
        if (p === target && !triggered) {
          triggered = true; rename(target, target + '.saved');
          if (kind === 'symlink') fs.symlinkSync(target + '.saved', target);
          else if (require('node:child_process').spawnSync('mkfifo', [target]).status !== 0) throw new Error('mkfifo failed');
        }
        return open.call(this, p, ...args);
      };
      require('node:module').syncBuiltinESMExports();
      import(require('node:url').pathToFileURL(modulePath).href).then(({cmdDoctor}) => {
        const result = cmdDoctor(); if (result !== 1 || !triggered) { console.error('expected refusal', result, triggered); process.exit(1); }
      });`
    for (const kind of ["symlink", "fifo"]) {
      const race = project(`plugin-race-${kind}`), target = join(race.home, ".config/opencode/plugins/test.ts"); put(target, "comment-gate.ts")
      const check = spawnSync(process.execPath, ["-e", injection, resolve("skill/scripts/src/ops/doctor.mjs"), target, kind], { cwd: race.root, env: { ...process.env, HOME: race.home, STOP_AI_SLOP_LANG: "en" }, encoding: "utf8", timeout: 30000 })
      assert.equal(check.error, undefined, check.error?.message); assert.equal(check.status, 0, check.stderr); assert.equal(readFileSync(target + ".saved", "utf8"), "comment-gate.ts")
    }
    const term = project("plugin-terminal"), termFile = join(term.home, ".config/opencode/plugins/escape\x1b[31m.ts")
    put(termFile, "comment-gate.ts"); const safe = run(term); assert.equal(safe.status, 0); assert.doesNotMatch(safe.stdout, /\x1b/)
  }
  const jsPlugin = project("plugin-js"), jsFile = join(jsPlugin.home, ".config/opencode/plugins/stub.js")
  put(jsFile, "export { default } from './comment-gate.js'\n")
  let jsResult = run(jsPlugin); assert.equal(jsResult.status, 0, jsResult.stdout); assert.match(jsResult.stdout, /OpenCode plugin: stub\.js/)
  const pluginDir = project("plugin-singular"), singularFile = join(pluginDir.home, ".config/opencode/plugin/comment-gate.ts")
  put(singularFile, "import './comment-gate.ts'\n")
  let singularResult = run(pluginDir); assert.equal(singularResult.status, 0, singularResult.stdout); assert.match(singularResult.stdout, /OpenCode plugin: comment-gate\.ts/)
  const neither = project("plugin-neither")
  let neitherResult = run(neither); assert.equal(neitherResult.status, 0, neitherResult.stdout); assert.doesNotMatch(neitherResult.stdout, /OpenCode plugin:/)
  console.log("doctor: bounded config, baseline and plugin enumeration passed")
} finally { rmSync(parent, { recursive: true, force: true }) }
