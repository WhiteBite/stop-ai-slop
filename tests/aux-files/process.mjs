#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"

const root = mkdtempSync(join(tmpdir(), "slop-aux-process-")), cli = resolve("skill/scripts/scan.mjs")
const paths = ["skill/scripts/src/ops/install.mjs", "skill/scripts/src/ops/doctor.mjs", "skill/scripts/src/ops/trend.mjs", "skill/scripts/src/arch/advanced.mjs", "skill/scripts/src/arch/checks.mjs", "skill/scripts/src/layers/verify/mutation-diff.mjs", "skill/scripts/src/ops/bench.mjs"].map((path) => resolve(path))
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", STOP_AI_SLOP_BENCH_CACHE: join(root, "bench") }
try {
  mkdirSync(join(root, ".git")); mkdirSync(join(root, ".git", "hooks")); mkdirSync(join(root, "bench", "fake--repo", ".git"), { recursive: true })
  const inject = `
    const cp = require('node:child_process'), {syncBuiltinESMExports} = require('node:module');
    cp.execFileSync = function(command, args, options) {
      if (options?.timeout !== (command === 'git' && args?.includes('fetch') ? 120000 : 10000) && !(options?.timeout === 120000 && command === 'git')) throw new Error('missing process timeout: ' + command);
      if (options?.killSignal !== 'SIGKILL') throw new Error('missing kill signal');
      const e = new Error('injected timeout'); e.code = 'ETIMEDOUT'; e.signal = 'SIGKILL'; throw e;
    };
    syncBuiltinESMExports();
    const [root, ...paths] = process.argv.slice(1);
    Promise.all(paths.map(p => import(require('node:url').pathToFileURL(p).href))).then(([install, doctor, trend, advanced, arch, mutation, bench]) => {
      const checks = [() => install.hooksDirFor(root), () => trend.appendTrendEntry(root, {}), () => advanced.collectGitChurn(root), () => arch.isDeslopPleaseAvailable(), () => arch.runDeslopPleaseBridge(root), () => mutation.selectMutationChanges(root, {staged:true})];
      for (const test of checks) { try {test(); console.error('expected timeout failure'); process.exit(1)} catch (e) {if (!/timeout/.test(e.message)) { console.error(e); process.exit(2) }} }
      if (doctor.cmdDoctor() !== 1) { console.error('doctor must fail'); process.exit(3) }
      if (bench.benchEnsureRepo('fake/repo', '0000000000000000000000000000000000000000') !== null) process.exit(4);
    });`
  const mock = spawnSync(process.execPath, ["-e", inject, root, ...paths], { cwd: root, env, encoding: "utf8", timeout: 20000 })
  assert.equal(mock.error, undefined, mock.error?.message); assert.equal(mock.status, 0, mock.stderr)
  if (process.platform !== "win32") {
    const bin = join(root, "bin"); mkdirSync(bin); const fakeGit = join(bin, "git"), pkg = join(root, "package.json"), hook = join(root, ".git", "hooks", "pre-commit")
    writeFileSync(pkg, '{"name":"preserve"}\n'); writeFileSync(hook, "# foreign hook\n")
    writeFileSync(fakeGit, "#!/bin/sh\ncase \"$1\" in config) exec sleep 60;; rev-parse) printf '.git/hooks\\n';; esac\n"); chmodSync(fakeGit, 0o755)
    const begin = Date.now()
    const out = spawnSync(process.execPath, [cli, "--install"], { cwd: root, env: { ...env, PATH: bin + ":" + env.PATH }, encoding: "utf8", timeout: 15000 })
    assert.equal(out.error, undefined, out.error?.message); assert.equal(out.status, 2, out.stderr); assert.match(out.stderr, /hooks path lookup failed/); assert.ok(Date.now() - begin < 14000)
    assert.equal(readFileSync(pkg, "utf8"), '{"name":"preserve"}\n'); assert.equal(readFileSync(hook, "utf8"), "# foreign hook\n")
    writeFileSync(fakeGit, "#!/bin/sh\ncase \"$1\" in config) echo bad-config >&2; exit 1;; rev-parse) printf '.git/hooks\\n';; esac\n"); chmodSync(fakeGit, 0o755)
    const bad = spawnSync(process.execPath, [cli, "--install"], { cwd: root, env: { ...env, PATH: bin + ":" + env.PATH }, encoding: "utf8", timeout: 5000 })
    assert.equal(bad.status, 2, bad.stderr); assert.match(bad.stderr, /hooks path lookup failed/); assert.equal(readFileSync(hook, "utf8"), "# foreign hook\n")
  }
  console.log("auxiliary processes: timeout handling, hooks lookup and no-write failure passed")
} finally { rmSync(root, { recursive: true, force: true }) }
