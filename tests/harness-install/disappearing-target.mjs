#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

import { initGit, isolateGitEnvironment } from "./git-fixture.mjs"

isolateGitEnvironment()

const parent = mkdtempSync(join(tmpdir(), "slop-disappearing-"))
const installer = resolve("skill/scripts/src/ops/install.mjs")
const pkg = '{"name":"fixture"}\n', script = "#!/bin/sh\necho old\n", json = '{"team":true}\n', rules = "# team policy\n"
const cases = [
  { mode: "install", rel: "package.json", content: pkg },
  { mode: "install", rel: ".git/hooks/pre-commit", content: script },
  { mode: "install", rel: ".git/hooks/commit-msg", content: script },
  ...[".codex/hooks.json", ".devin/hooks.v1.json", ".github/hooks/stop-ai-slop.json", ".claude/settings.json"].map((rel) => ({ mode: "hooks", rel, content: json })),
  ...[".cursor/rules/stop-ai-slop.mdc", ".windsurfrules", "CONVENTIONS.md", ".clinerules", ".devin/rules/stop-ai-slop.md", ".github/copilot-instructions.md"].map((rel) => ({ mode: "rules", rel, content: rules })),
]
const code = `
  const fs = require('node:fs'), { syncBuiltinESMExports } = require('node:module');
  const [modulePath, target, kind, timing] = process.argv.slice(1);
  const open = fs.openSync, read = fs.readSync, rename = fs.renameSync;
  let targetFd = null, triggered = false;
  fs.openSync = function(p, ...args) {
    if (p === target && timing === 'open' && !triggered) { triggered = true; rename(target, target + '.saved'); }
    const fd = open.call(this, p, ...args);
    if (p === target) targetFd = fd;
    return fd;
  };
  fs.readSync = function(fd, ...args) {
    const count = read.call(this, fd, ...args);
    if (fd === targetFd && timing === 'read' && !triggered) { triggered = true; rename(target, target + '.saved'); }
    return count;
  };
  syncBuiltinESMExports();
  import(require('node:url').pathToFileURL(modulePath).href).then((m) => {
    const result = kind === 'install' ? m.cmdInstall(false) : kind === 'hooks' ? m.cmdInstallHooks(true, { allowLocalPaths: true }) : m.cmdInstallRules();
    if (result !== 2 || !triggered) { console.error('expected refusal:', result, triggered); process.exit(1); }
  });`
function put(path, content) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content) }
try {
  for (const [index, entry] of cases.entries()) for (const timing of ["open", "read"]) {
    const root = join(parent, `${index}-${timing}`); mkdirSync(root)
    const target = join(root, entry.rel)
    if (entry.mode === "install") { initGit(root); put(join(root, "package.json"), pkg) }
    put(target, entry.content)
    const result = spawnSync(process.execPath, ["-e", code, installer, target, entry.mode, timing], { cwd: root, encoding: "utf8", timeout: 30000 })
    assert.equal(result.error, undefined, `${entry.rel}: ${result.error?.message}`)
    assert.equal(result.status, 0, `${entry.rel} ${timing}: ${result.stderr}`)
    assert.equal(existsSync(target), false, `${entry.rel} must not be recreated`)
    assert.equal(readFileSync(target + ".saved", "utf8"), entry.content)
    if (entry.mode === "install" && entry.rel !== "package.json") assert.equal(readFileSync(join(root, "package.json"), "utf8"), pkg)
    const forbidden = entry.mode === "hooks" ? cases.filter((e) => e.mode === "hooks").map((e) => e.rel)
      : entry.mode === "rules" ? cases.filter((e) => e.mode === "rules").map((e) => e.rel) : [".git/hooks/pre-commit", ".git/hooks/commit-msg"]
    for (const rel of forbidden) assert.equal(existsSync(join(root, rel)), false, `${entry.rel}: unexpected write ${rel}`)
    assert.ok(!readdirSync(dirname(target)).some((name) => name.endsWith(".tmp")), `${entry.rel}: temp remains`)
  }
  console.log("installer: disappearance after initial stat fails closed across package, git hooks, agent hooks and rules")
} finally { rmSync(parent, { recursive: true, force: true }) }
