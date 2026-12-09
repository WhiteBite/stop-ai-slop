#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { appendFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

import { initGit, isolateGitEnvironment } from "./git-fixture.mjs"

isolateGitEnvironment()
const cli = resolve("skill/scripts/scan.mjs")
const put = (dir, rel, data) => { const file = join(dir, rel); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data, null, 2) + "\n"); return file }
const get = (dir, rel) => JSON.parse(readFileSync(join(dir, rel), "utf8"))
const run = (dir, args) => { const r = spawnSync(process.execPath, [cli, "--lang", "en", ...args], { cwd: dir, encoding: "utf8", timeout: 60000 }); if (r.error) throw r.error; return r }

const roots = []
const project = (name) => { const dir = mkdtempSync(join(tmpdir(), `slop-uninstall-${name}-`)); roots.push(dir); initGit(dir); return dir }
try {
  {
    const dir = project("main")
    put(dir, "package.json", { name: "fixture", scripts: { test: "vitest" } })
    put(dir, ".codex/hooks.json", { hooks: { PreToolUse: [{ matcher: "Write", hooks: [{ type: "command", command: "echo foreign" }] }] }, other: { keep: true } })
    put(dir, ".github/copilot-instructions.md", "# My instructions\n")
    let r = run(dir, ["--install"])
    assert.equal(r.status, 0, `install: ${r.stderr}`)
    r = run(dir, ["--install-hooks", "--epistemic"])
    assert.equal(r.status, 0, `install-hooks: ${r.stderr}`)
    r = run(dir, ["--install-rules"])
    assert.equal(r.status, 0, `install-rules: ${r.stderr}`)
    const pkg = get(dir, "package.json")
    pkg.scripts.lint = "eslint ."
    put(dir, "package.json", pkg)
    appendFileSync(join(dir, ".windsurfrules"), "\n# user note\n")
    appendFileSync(join(dir, ".git/hooks/pre-commit"), "# user hook line\n")
    appendFileSync(join(dir, ".git/hooks/commit-msg"), "# user commit-msg line\n")

    r = run(dir, ["--uninstall"])
    assert.equal(r.status, 0, `uninstall: ${r.stderr}`)
    const after = get(dir, "package.json")
    assert.deepEqual(Object.keys(after.scripts).sort(), ["lint", "test"], `npm scripts not fully removed: ${JSON.stringify(after.scripts)}`)
    const hook = readFileSync(join(dir, ".git/hooks/pre-commit"), "utf8")
    assert.ok(hook.includes("# user hook line") && !hook.includes("slop-gate"), `pre-commit not cleaned: ${hook}`)
    const commitMsg = readFileSync(join(dir, ".git/hooks/commit-msg"), "utf8")
    assert.ok(commitMsg.includes("# user commit-msg line") && !commitMsg.includes("slop-gate"), `commit-msg not cleaned: ${commitMsg}`)

    r = run(dir, ["--uninstall-hooks", "--epistemic"])
    assert.equal(r.status, 0, `uninstall-hooks: ${r.stderr}`)
    const codex = get(dir, ".codex/hooks.json")
    const commands = codex.hooks.PreToolUse.flatMap((e) => e.hooks.map((h) => h.command))
    assert.deepEqual(commands, ["echo foreign"], `foreign codex hook lost: ${JSON.stringify(commands)}`)
    assert.equal(codex.other.keep, true, "foreign top-level data lost")
    for (const rel of [".devin/hooks.v1.json", ".claude/settings.json", ".github/hooks/stop-ai-slop.json"]) {
      assert.equal(existsSync(join(dir, rel)), false, `${rel} should be deleted`)
    }

    r = run(dir, ["--uninstall-rules"])
    assert.equal(r.status, 0, `uninstall-rules: ${r.stderr}`)
    const copilot = readFileSync(join(dir, ".github/copilot-instructions.md"), "utf8")
    assert.ok(copilot.includes("# My instructions") && !copilot.includes("stop-ai-slop >>>"), `copilot block not removed: ${copilot}`)
    const windsurf = readFileSync(join(dir, ".windsurfrules"), "utf8")
    assert.ok(windsurf.includes("# user note"), "user-edited windsurf rules lost")
    for (const rel of [".clinerules", "CONVENTIONS.md", ".cursor/rules/stop-ai-slop.mdc", ".devin/rules/stop-ai-slop.md"]) {
      assert.equal(existsSync(join(dir, rel)), false, `${rel} should be deleted`)
    }

    const snapPaths = ["package.json", ".git/hooks/pre-commit", ".git/hooks/commit-msg", ".codex/hooks.json", ".github/copilot-instructions.md", ".windsurfrules"]
    const snap = snapPaths.map((rel) => readFileSync(join(dir, rel), "utf8"))
    for (const args of [["--uninstall"], ["--uninstall-hooks", "--epistemic"], ["--uninstall-rules"]]) {
      const again = run(dir, args)
      assert.equal(again.status, 0, `repeat ${args}: ${again.stderr}`)
    }
    assert.deepEqual(snapPaths.map((rel) => readFileSync(join(dir, rel), "utf8")), snap, "repeat uninstall changed files")
  }
  {
    const dir = project("foreign")
    put(dir, "package.json", { name: "fixture", scripts: {
      "stop-ai-slop": "node \"/other/tool/scan.mjs\" --staged",
      "stop-ai-slop:all": "npx foreign-tool",
      test: "vitest",
    } })
    put(dir, ".git/hooks/pre-commit", "#!/bin/sh\necho hi\n# >>> slop-gate >>>\nmodified block\n# <<< slop-gate <<<\n")
    put(dir, ".codex/hooks.json", { hooks: { PreToolUse: [
      { matcher: "Write", hooks: [
        { type: "command", command: "node \"/old/stop-ai-slop/skill/scripts/scan.mjs\" --pre-tool" },
        { type: "command", command: "sh \"/old/stop-ai-slop/skill/scripts/pre-tool-native.sh\" --prompt-guard" },
        { type: "command", command: "echo foreign" },
      ] },
    ] } })
    put(dir, ".windsurfrules", "# foreign rules\n")
    let r = run(dir, ["--uninstall"])
    assert.equal(r.status, 0, `uninstall foreign: ${r.stderr}`)
    const pkg = get(dir, "package.json")
    assert.equal(pkg.scripts["stop-ai-slop"], "node \"/other/tool/scan.mjs\" --staged", "foreign npm script removed")
    assert.equal(pkg.scripts["stop-ai-slop:all"], "npx foreign-tool", "foreign npm script removed")
    assert.equal(pkg.scripts.test, "vitest")
    const hook = readFileSync(join(dir, ".git/hooks/pre-commit"), "utf8")
    assert.ok(hook.includes("modified block") && hook.includes("echo hi"), `modified pre-commit block lost: ${hook}`)
    r = run(dir, ["--uninstall-hooks"])
    assert.equal(r.status, 0, `uninstall-hooks foreign: ${r.stderr}`)
    const codex = get(dir, ".codex/hooks.json")
    const commands = codex.hooks.PreToolUse.flatMap((e) => e.hooks.map((h) => h.command))
    assert.deepEqual(commands, ["echo foreign"], `legacy/native commands not removed: ${JSON.stringify(commands)}`)
    r = run(dir, ["--uninstall-rules"])
    assert.equal(r.status, 0, `uninstall-rules foreign: ${r.stderr}`)
    assert.equal(readFileSync(join(dir, ".windsurfrules"), "utf8"), "# foreign rules\n", "foreign rules file touched")
  }
  {
    const dir = project("badjson")
    const text = '{ "name": "fixture", oops }\n'
    const pkg = put(dir, "package.json", text)
    let r = run(dir, ["--uninstall"])
    assert.equal(r.status, 2, `uninstall bad json: ${r.stderr}`)
    assert.match(r.stderr, /not valid JSON/)
    assert.equal(readFileSync(pkg, "utf8"), text)
    const dup = '{"name":"a","name":"b"}\n'
    writeFileSync(pkg, dup)
    r = run(dir, ["--uninstall"])
    assert.equal(r.status, 2, `uninstall dup json: ${r.stderr}`)
    assert.match(r.stderr, /duplicate keys/)
    assert.equal(readFileSync(pkg, "utf8"), dup)
  }
  console.log("installer uninstall: own-content removal, foreign preservation and idempotence passed")
} finally { for (const dir of roots) rmSync(dir, { recursive: true, force: true }) }
