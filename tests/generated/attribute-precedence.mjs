#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { linkSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { loadGitattributesGenerated } from "../../skill/scripts/src/generated.mjs"
import { evaluateEdit } from "../../skill/scripts/src/gate/gate.mjs"
import { initGit, isolateGitEnvironment } from "../harness-install/git-fixture.mjs"
isolateGitEnvironment(); process.env.STOP_AI_SLOP_LANG = "en"
const root = mkdtempSync(join(tmpdir(), "slop-attrs-priority-")), cli = resolve("skill/scripts/scan.mjs")
function git(...args) { const r = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { cwd: root, encoding: "utf8", timeout: 10000 }); assert.equal(r.status, 0, r.stderr); return r.stdout }
function run(...args) { const r = spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8", timeout: 30000 }); assert.equal(r.error, undefined, r.error?.message); return r }
function mcpScan(path) {
  const messages = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "slop_scan", arguments: { path } } },
  ]
  const r = spawnSync(process.execPath, [cli, "--mcp"], { cwd: root, input: messages.map(JSON.stringify).join("\n") + "\n", encoding: "utf8", timeout: 30000 })
  assert.equal(r.error, undefined, r.error?.message); assert.equal(r.status, 0, r.stderr)
  return r.stdout.trim().split("\n").map(JSON.parse).find((reply) => reply.id === 2).result
}
try {
  initGit(root); mkdirSync(join(root, "src")); mkdirSync(join(root, "other"))
  const file = join(root, "src/a.ts"), attrs = join(root, ".gitattributes"), nested = join(root, "src/.gitattributes")
  const clean = "const x = 1\n", slop = "// alpha beta\n// gamma delta\nconst x = 1\n"
  writeFileSync(file, clean); git("add", "src/a.ts"); git("commit", "-qm", "base"); writeFileSync(file, slop); git("add", "src/a.ts")
  const cases = [
    ["*.ts linguist-generated\nsrc/a.ts -linguist-generated\n", false, "unset"],
    ["*.ts linguist-generated\nsrc/a.ts !linguist-generated\n", false, "unspecified"],
    ["*.ts linguist-generated\nsrc/a.ts linguist-generated=false\n", false, "false"],
    ["*.ts -linguist-generated\nsrc/a.ts linguist-generated\n", true, "set"],
    ["src/ linguist-generated\n", false, "unspecified"],
    ["*.ts linguist-generated -linguist-generated\n", false, "unset"],
    ["*.ts -linguist-generated linguist-generated\n", true, "set"],
  ]
  for (const [text, expected, gitValue] of cases) {
    writeFileSync(attrs, text)
    assert.match(git("check-attr", "linguist-generated", "--", "src/a.ts"), new RegExp(`: ${gitValue}\\n$`))
    assert.equal(loadGitattributesGenerated(root)("src/a.ts"), expected, text)
    assert.equal(run("scan", "src/a.ts").status, expected ? 0 : 1, text)
    assert.equal(run("--staged").status, expected ? 0 : 1, text)
    writeFileSync(file, clean)
    assert.equal(evaluateEdit("write", { filePath: file, content: slop }, { root, disableBreaker: true }).blocked, !expected, text)
    writeFileSync(file, slop)
  }
  writeFileSync(attrs, "*.ts linguist-generated\n")
  const gitRoot = git("rev-parse", "--show-toplevel").trim()
  writeFileSync(file, clean)
  assert.equal(evaluateEdit("write", { filePath: file, content: slop }, { root: gitRoot, disableBreaker: true }).blocked, false, "Git root and filesystem aliases identify the same existing file")
  assert.equal(evaluateEdit("write", { filePath: join(root, "src/new.ts"), content: slop }, { root: gitRoot, disableBreaker: true }).blocked, false, "new file under aliased root")
  assert.equal(evaluateEdit("write", { filePath: join(root, "../outside.ts"), content: slop }, { root: gitRoot, disableBreaker: true }).blocked, true, "outside file must not inherit root exemptions")
  writeFileSync(file, slop)
  const generatedMcp = mcpScan(file)
  assert.notEqual(generatedMcp.isError, true)
  assert.doesNotMatch(JSON.stringify(generatedMcp), /multi-line-comment/)
  for (const nestedText of ["*.ts -linguist-generated\n", "*.ts linguist-generated\n", "*.ts other=value\n"]) {
    writeFileSync(nested, nestedText)
    assert.equal(loadGitattributesGenerated(root)("src/a.ts"), false)
    assert.equal(run("scan", "src/a.ts").status, 1)
    assert.equal(run("--staged").status, 1)
    writeFileSync(file, clean)
    assert.equal(evaluateEdit("write", { filePath: file, content: slop }, { root, disableBreaker: true }).blocked, true)
    writeFileSync(file, slop)
  }
  rmSync(nested); assert.equal(loadGitattributesGenerated(root)("src/a.ts"), true)
  writeFileSync(nested, Buffer.from([0xff])); assert.throws(() => loadGitattributesGenerated(root)("src/a.ts"), /UTF-8/); assert.equal(run("scan", "src/a.ts").status, 2)
  assert.equal(mcpScan(file).isError, true, "MCP must inspect nested metadata even when Git and file paths use different aliases")
  rmSync(nested); writeFileSync(nested, "invalid\0"); assert.throws(() => loadGitattributesGenerated(root)("src/a.ts"), /NUL/)
  rmSync(nested)
  if (process.platform !== "win32") {
    const outside = join(root, "other/attributes"); writeFileSync(outside, "*.ts text\n")
    symlinkSync(outside, nested); assert.throws(() => loadGitattributesGenerated(root)("src/a.ts"), /symlink/i); rmSync(nested)
    linkSync(outside, nested); assert.throws(() => loadGitattributesGenerated(root)("src/a.ts"), /single-link/i); rmSync(nested)
  }
  assert.equal(loadGitattributesGenerated(root)("../escape.ts"), false)
  console.log("generated attributes: Git root precedence and conservative bounded nested overrides passed")
} finally { rmSync(root, { recursive: true, force: true }) }
