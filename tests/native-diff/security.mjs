#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const native = resolve(process.argv[2] ?? "target/release/stop-ai-slop")
const reference = resolve("skill/scripts/scan.mjs")
const dir = mkdtempSync(join(tmpdir(), "native-diff-security-"))
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
function run(exe, args, input) {
  const result = spawnSync(exe, args, { cwd: dir, env, input, encoding: "utf8", timeout: 30000, maxBuffer: 16 * 1024 * 1024 })
  assert.equal(result.error, undefined, result.error?.message); assert.equal(result.signal, null); return result
}
function git(...args) { const p = run("git", args); assert.equal(p.status, 0, p.stderr); return p.stdout }
function scan(engine, ...args) { return engine === "node" ? run(process.execPath, [reference, ...args]) : run(native, args) }
function both(expected, ...args) {
  for (const engine of ["node", "native"]) {
    const out = scan(engine, ...args)
    assert.equal(out.status, expected, `${engine} ${args.join(" ")}: ${out.stdout}\n${out.stderr}`)
    if (expected === 2) assert.equal(out.stdout, "", engine)
  }
}
try {
  git("init", "-q"); git("config", "user.name", "Test"); git("config", "user.email", "test@example.org")
  const marker = join(dir, "external-diff-ran")
  if (process.platform !== "win32") {
    const external = join(dir, "external-diff.sh")
    writeFileSync(external, '#!/bin/sh\nprintf x > "$MALICIOUS_MARKER"\n', { mode: 0o755 })
    env.MALICIOUS_MARKER = marker
    git("config", "diff.external", external)
  }
  mkdirSync(join(dir, "tests")); mkdirSync(join(dir, ".husky"))
  // Windows rejects quote characters in filenames; café keeps Git quoted-path coverage.
  const quotedTestName = process.platform === "win32" ? "café.test.ts" : 'quote" name.test.ts'
  writeFileSync(join(dir, "a.ts"), "const x = 1\n")
  writeFileSync(join(dir, "tests", quotedTestName), "expect(a).toBe(1)\n")
  writeFileSync(join(dir, ".husky/pre-commit"), "node scanner.mjs\n")
  git("add", "."); git("commit", "-qm", "base"); git("tag", "-a", "fixture", "-m", "tag")
  mkdirSync(join(dir, ".git/info"), { recursive: true })
  writeFileSync(join(dir, ".git/info/attributes"), "*.ts -diff\n.husky/* -diff\n")
  writeFileSync(join(dir, "a.ts"), "const x = 1\n// alpha beta\n// gamma delta\n")
  git("rm", `tests/${quotedTestName}`, ".husky/pre-commit")
  writeFileSync(join(dir, "logo.png"), Buffer.from([0, 255, 1])); git("add", "-A")
  for (const scope of [["--staged"], ["--diff", "HEAD"], ["--diff", "fixture"]]) {
    both(1, ...scope)
    both(1, "--integrity", ...scope)
    for (const engine of ["node", "native"]) {
      const result = scan(engine, "--integrity", ...scope, "--format", "json")
      const rules = JSON.parse(result.stdout).diagnostics
      assert.ok(rules.some((d) => d.ruleId === "integrity/assert-drop" && d.location.path === `tests/${quotedTestName}`), `${engine}: removed assertions`)
      assert.ok(rules.some((d) => d.ruleId === "integrity/harness-tamper"), `${engine}: removed hook`)
    }
  }
  for (const ref of ["-R", "HEAD..HEAD", "HEAD...HEAD", "absent", "x".repeat(1025)]) {
    for (const mode of [[], ["--integrity"], ["--harness"], ["--drift"]]) both(2, ...mode, "--diff", ref)
  }
  // Quoted paths retain their exact bytes in both the gate and integrity parser.
  const names = [" leading.ts", "café.ts", ...(process.platform === "win32" ? [] : ["tab\tname.ts", "new\nline.ts", 'quote"name.ts'])]
  for (const name of names) writeFileSync(join(dir, name), "// alpha beta\n// gamma delta\ntry { f() } catch (e) {}\n")
  git("add", "--", ...names)
  for (const scope of [["--staged"], ["--diff", "HEAD"]]) {
    for (const engine of ["node", "native"]) {
      for (const mode of [[], ["--integrity"]]) {
        const result = scan(engine, ...mode, ...scope, "--format", "json")
        assert.equal(result.status, 1, result.stderr)
        const findings = JSON.parse(result.stdout).diagnostics
        for (const name of names) assert.ok(findings.some((d) => d.location.path === name && d.ruleId === (mode.length ? "integrity/empty-catch" : "multi-line-comment")), `${engine} ${JSON.stringify(name)}`)
      }
    }
  }
  // A symlink replacing a diff input must not be followed for context.
  if (process.platform !== "win32") {
    rmSync(join(dir, "a.ts")); symlinkSync(join(dir, "logo.png"), join(dir, "a.ts"))
    for (const mode of [[], ["--integrity"], ["--harness"]]) both(2, ...mode, "--diff", "HEAD")
    rmSync(join(dir, "a.ts"))
  }
  writeFileSync(join(dir, "a.ts"), Buffer.from([0, 1, 2])); git("add", "a.ts")
  for (const scope of [["--staged"], ["--diff", "HEAD"]]) {
    for (const mode of [[], ["--integrity"], ["--harness"], ["--drift"]]) both(2, ...mode, ...scope)
    assert.equal(scan("native", "--mutation-plan", ...scope).status, 2)
  }
  writeFileSync(join(dir, "a.ts"), Buffer.from([0x2f, 0x2f, 0x20, 0xff, 0x0a])); git("add", "a.ts")
  for (const scope of [["--staged"], ["--diff", "HEAD"]]) both(2, ...scope)
  git("reset", "--hard", "-q", "HEAD")
  if (process.platform !== "win32") {
    const invalidPath = Buffer.concat([Buffer.from(dir + "/"), Buffer.from([0xff]), Buffer.from(".ts")])
    writeFileSync(invalidPath, "// alpha beta\n// gamma delta\n"); git("add", "-A")
    for (const scope of [["--staged"], ["--diff", "HEAD"]]) for (const mode of [[], ["--integrity"], ["--harness"]]) both(2, ...mode, ...scope)
    git("reset", "--hard", "-q", "HEAD")
  }
  const oid = git("rev-parse", "HEAD:a.ts").trim(); git("update-index", "--force-remove", "--", "a.ts")
  const conflict = run("git", ["update-index", "--index-info"], `100644 ${oid} 1\ta.ts\n100644 ${oid} 2\ta.ts\n100644 ${oid} 3\ta.ts\n`)
  assert.equal(conflict.status, 0, conflict.stderr)
  for (const scope of [["--staged"], ["--diff", "HEAD"]]) for (const mode of [[], ["--integrity"], ["--harness"]]) both(2, ...mode, ...scope)
  assert.equal(existsSync(marker), false, "external diff must not run")
  console.log("native diff: binary attributes, removed paths, strict UTF-8, revisions and conflicts match Node on Linux")
} finally { rmSync(dir, { recursive: true, force: true }) }
