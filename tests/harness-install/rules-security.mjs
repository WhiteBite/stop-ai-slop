#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { cpSync, existsSync, linkSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

const scanner = resolve("skill/scripts/scan.mjs")
const temp = realpathSync(mkdtempSync(join(tmpdir(), "slop-rules-security-")))
const ruleFiles = [".cursor/rules/stop-ai-slop.mdc", ".windsurfrules", "CONVENTIONS.md", ".clinerules", ".devin/rules/stop-ai-slop.md", ".github/copilot-instructions.md"]
function run(root, args, executable = scanner) {
  const result = spawnSync(process.execPath, [executable, ...args], { cwd: root, encoding: "utf8", timeout: 30000 })
  assert.equal(result.error, undefined, result.error?.message)
  return result
}
function put(root, rel, text) { const path = join(root, rel); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text) }
try {
  const project = join(temp, "foreign"); mkdirSync(project)
  const cursor = ruleFiles[0], devin = ruleFiles[4]
  put(project, cursor, "---\ndescription: Other project\n---\nTeam policy.\n")
  put(project, devin, "Project-specific Devin instructions.\n")
  let result = run(project, ["--install-rules"])
  assert.equal(result.status, 0, result.stderr)
  assert.equal(readFileSync(join(project, cursor), "utf8"), "---\ndescription: Other project\n---\nTeam policy.\n")
  assert.equal(readFileSync(join(project, devin), "utf8"), "Project-specific Devin instructions.\n")
  for (const rel of [cursor, devin]) assert.ok(result.stdout.split("\n").some((line) => line.includes(rel) && line.includes("пропущен")))
  const clean = join(temp, "clean"); mkdirSync(clean)
  assert.equal(run(clean, ["--install-rules"]).status, 0)
  for (const rel of [cursor, devin]) {
    const path = join(clean, rel), modified = readFileSync(path, "utf8") + "Personal modification.\n"
    writeFileSync(path, modified)
    assert.equal(run(clean, ["--install-rules"]).status, 0)
    assert.equal(readFileSync(path, "utf8"), modified, `modified ${rel} must not be overwritten`)
  }
  const copilotRoot = join(temp, "ambiguous-copilot"); mkdirSync(copilotRoot)
  const copilotFile = ".github/copilot-instructions.md"
  const htmlOpen = "<!-- >>> stop-ai-slop >>> -->", htmlClose = "<!-- <<< stop-ai-slop <<< -->"
  for (const text of [`${htmlOpen}\nuser content\n`, `${htmlClose}\n${htmlOpen}\n`, `${htmlOpen}\n${htmlClose}\n${htmlOpen}\n${htmlClose}\n`, `prefix ${htmlOpen}\n${htmlClose}\n`]) {
    put(copilotRoot, copilotFile, text)
    const out = run(copilotRoot, ["--install-rules"])
    assert.equal(out.status, 0, out.stderr); assert.match(out.stdout, /неоднозначные маркеры/)
    assert.equal(readFileSync(join(copilotRoot, copilotFile), "utf8"), text)
  }
  const precommitRoot = join(temp, "ambiguous-precommit"); mkdirSync(precommitRoot)
  mkdirSync(join(precommitRoot, ".git/hooks"), { recursive: true })
  const prePkg = '{"name":"untouched"}\n'; put(precommitRoot, "package.json", prePkg)
  const shellOpen = "# >>> slop-gate >>>", shellClose = "# <<< slop-gate <<<"
  for (const text of [`#!/bin/sh\n${shellOpen}\necho keep\n`, `${shellClose}\n${shellOpen}\n`, `${shellOpen}\n${shellClose}\n${shellOpen}\n${shellClose}\n`, `echo ${shellOpen}\n${shellClose}\n`]) {
    put(precommitRoot, ".git/hooks/pre-commit", text)
    const out = run(precommitRoot, ["--install"])
    assert.equal(out.status, 2, out.stderr); assert.match(out.stderr, /ambiguous.*markers/)
    assert.equal(readFileSync(join(precommitRoot, ".git/hooks/pre-commit"), "utf8"), text)
    assert.equal(readFileSync(join(precommitRoot, "package.json"), "utf8"), prePkg)
  }
  const npmRoot = join(temp, "npm-foreign"); mkdirSync(npmRoot)
  const scripts = { "stop-ai-slop": "npm run custom-gate", "stop-ai-slop:all": "echo keep my scan", test: "echo test" }
  put(npmRoot, "package.json", JSON.stringify({ name: "fixture", scripts }, null, 2) + "\n")
  result = run(npmRoot, ["--install"])
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(readFileSync(join(npmRoot, "package.json"), "utf8")).scripts, scripts)
  assert.match(result.stdout, /scripts.stop-ai-slop.*пропущен/)
  const old = 'node "/old/stop-ai-slop/skill/scripts/scan.mjs" --staged --strict'
  put(npmRoot, "package.json", JSON.stringify({ scripts: { "stop-ai-slop": old, "stop-ai-slop:all": "echo keep my scan" } }))
  result = run(npmRoot, ["--install"])
  assert.equal(result.status, 0, result.stderr)
  const refreshed = JSON.parse(readFileSync(join(npmRoot, "package.json"), "utf8")).scripts
  assert.equal(refreshed["stop-ai-slop"], `node "${scanner.replaceAll("\\", "/")}" --staged`)
  assert.equal(refreshed["stop-ai-slop:all"], "echo keep my scan")
  for (const value of [null, [], "bad"]) {
    const text = JSON.stringify({ scripts: value }); put(npmRoot, "package.json", text)
    assert.equal(run(npmRoot, ["--install"]).status, 2)
    assert.equal(readFileSync(join(npmRoot, "package.json"), "utf8"), text)
  }
  if (process.platform !== "win32") {
    for (const [i, rel] of ruleFiles.entries()) {
      const root = join(temp, `rules-link-${i}`), outside = join(temp, `rules-outside-${i}`)
      mkdirSync(root); put(root, ".windsurfrules", "untouched\n"); mkdirSync(dirname(join(root, rel)), { recursive: true })
      writeFileSync(outside, "outside\n")
      if (rel === ".windsurfrules") rmSync(join(root, rel))
      symlinkSync(outside, join(root, rel))
      result = run(root, ["--install-rules"])
      assert.equal(result.status, 2, `${rel}: ${result.stderr}`)
      assert.equal(readFileSync(outside, "utf8"), "outside\n")
      for (const other of ruleFiles) if (other !== rel && other !== ".windsurfrules") assert.equal(existsSync(join(root, other)), false, `preflight wrote ${other}`)
      if (rel !== ".windsurfrules") assert.equal(readFileSync(join(root, ".windsurfrules"), "utf8"), "untouched\n")
    }
    const hooksDirectory = join(temp, "hooks-directory"); mkdirSync(hooksDirectory)
    mkdirSync(join(hooksDirectory, ".devin/hooks.v1.json"), { recursive: true })
    result = run(hooksDirectory, ["--install-hooks"])
    assert.equal(result.status, 2); assert.equal(existsSync(join(hooksDirectory, ".codex/hooks.json")), false)
    const hooksHard = join(temp, "hooks-hardlink"), hookOutside = join(temp, "hooks-hardlink-outside")
    mkdirSync(join(hooksHard, ".devin"), { recursive: true }); writeFileSync(hookOutside, "{}\n")
    linkSync(hookOutside, join(hooksHard, ".devin/hooks.v1.json"))
    result = run(hooksHard, ["--install-hooks"])
    assert.equal(result.status, 2); assert.equal(readFileSync(hookOutside, "utf8"), "{}\n")
    assert.equal(existsSync(join(hooksHard, ".codex/hooks.json")), false)
    const special = join(temp, "rules-directory"); mkdirSync(special)
    mkdirSync(join(special, ".devin/rules/stop-ai-slop.md"), { recursive: true })
    result = run(special, ["--install-rules"])
    assert.equal(result.status, 2); assert.equal(existsSync(join(special, cursor)), false)
    const hardRules = join(temp, "rules-hardlink"), hardOutside = join(temp, "hardlink-outside")
    mkdirSync(hardRules); writeFileSync(hardOutside, "outside\n"); linkSync(hardOutside, join(hardRules, ".windsurfrules"))
    result = run(hardRules, ["--install-rules"])
    assert.equal(result.status, 2); assert.equal(readFileSync(hardOutside, "utf8"), "outside\n")
    assert.equal(existsSync(join(hardRules, cursor)), false)
    const root = join(temp, "install-package-link"); mkdirSync(root); mkdirSync(join(root, ".git/hooks"), { recursive: true })
    const pkg = join(temp, "external-package.json"); writeFileSync(pkg, '{"name":"unchanged"}\n'); symlinkSync(pkg, join(root, "package.json"))
    result = run(root, ["--install"])
    assert.equal(result.status, 2, result.stderr); assert.equal(readFileSync(pkg, "utf8"), '{"name":"unchanged"}\n')
    assert.equal(existsSync(join(root, ".git/hooks/pre-commit")), false)
    const hardProject = join(temp, "install-hardlink"); mkdirSync(hardProject); mkdirSync(join(hardProject, ".git/hooks"), { recursive: true })
    linkSync(pkg, join(hardProject, "package.json"))
    result = run(hardProject, ["--install"])
    assert.equal(result.status, 2); assert.equal(readFileSync(pkg, "utf8"), '{"name":"unchanged"}\n')
    assert.equal(existsSync(join(hardProject, ".git/hooks/pre-commit")), false)
    const root2 = join(temp, "install-hook-link"); mkdirSync(root2); mkdirSync(join(root2, ".git/hooks"), { recursive: true })
    const pkgText = '{"name":"unchanged"}\n'; put(root2, "package.json", pkgText)
    const external = join(temp, "external-hook"); writeFileSync(external, "untouched\n"); symlinkSync(external, join(root2, ".git/hooks/pre-commit"))
    result = run(root2, ["--install"])
    assert.equal(result.status, 2, result.stderr); assert.equal(readFileSync(join(root2, "package.json"), "utf8"), pkgText)
    assert.equal(readFileSync(external, "utf8"), "untouched\n")
  }
  const unsafeSkill = join(temp, "skill-$(unexpected)")
  cpSync(resolve("skill"), unsafeSkill, { recursive: true })
  const copiedCli = join(unsafeSkill, "scripts/scan.mjs"), quotedProject = join(temp, "quoted-project")
  mkdirSync(quotedProject); put(quotedProject, "package.json", '{"name":"fixture"}\n')
  const before = readFileSync(join(quotedProject, "package.json"), "utf8")
  for (const args of [["--install"], ["--install-hooks"], ["--install-hooks", "--epistemic"]]) {
    result = run(quotedProject, args, copiedCli)
    assert.equal(result.status, 2, `${args.join(" ")}: ${result.stderr}`)
    assert.match(result.stderr, /cannot be quoted safely/)
    assert.equal(readFileSync(join(quotedProject, "package.json"), "utf8"), before)
    assert.equal(existsSync(join(quotedProject, ".codex/hooks.json")), false)
  }
  console.log("install security: foreign/modified rules preserved, POSIX link/type preflight, npm conflicts and unsafe scanner path rejected")
} finally { rmSync(temp, { recursive: true, force: true }) }
