#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
const scanner = fileURLToPath(new URL("../../skill/scripts/scan.mjs", import.meta.url))
const binary = resolve(process.argv[2] ?? "target/release/stop-ai-slop")
const dir = realpathSync(mkdtempSync(join(tmpdir(), "slop-ui-snapshot-")))
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete env[key]
function run(command, args) { const r = spawnSync(command, args, { cwd: dir, env, encoding: "utf8", timeout: 30000 }); assert.equal(r.error, undefined, r.error?.message); return r }
const native = (...args) => run(binary, args)
const node = (...args) => run(process.execPath, [scanner, ...args])
try {
  const html = `<html lang="en"><a href="/a">a</a><Link to="/route">Route</Link><a href="#">empty</a>
<input id="email"><input aria-label="Name"><textarea name="note"></textarea><button onClick={save}> Save  now </button>
<h1> Hello  world </h1><h2>😀 A</h2><form onSubmit={send}></form><button onClick={other}>Other</button></html>`
  writeFileSync(join(dir, "page.html"), html)
  writeFileSync(join(dir, "style.css"), ".x { color: red }")
  mkdirSync(join(dir, "cases"))
  const examples = [
    `<A HREF=' /upper '>x</A><a href="#">x</a><Link to={abc}>link</Link>`,
    `<input id=' first ' name='second'><select aria-label="Choice"></select>`,
    `<h1> More\n than  spaces </h1><h2><span>nested</span></h2><h3>Ä 😀</h3>`,
    `<button> One  two </button><button>😀</button><button><b>nested</b></button>`,
    `<button onClick={x} onclick="x" @click="x">go</button><form onsubmit="x" @submit="x"></form>`,
    `<a href="/😀">emoji</a><a href="/a">a</a><a href="/😀">dup</a>`,
  ]
  for (let i = 0; i < examples.length; i++) writeFileSync(join(dir, "cases", `${i}.tsx`), examples[i])
  writeFileSync(join(dir, "cases", "stress.html"), Array.from({ length: 100 }, (_, i) => `<a href="/item/${i}">item</a><input name="x${i}"><h2>Title ${i}</h2><button onClick={x}>Do ${i}</button>`).join("\n"))
  mkdirSync(join(dir, "skip")); writeFileSync(join(dir, "skip", "skipped.html"), '<a href="/skip">x</a>')
  writeFileSync(join(dir, ".stop-ai-slop.yaml"), "excludePaths:\n  - skip\n")
  let result = node("--ui", "--before", "node.json"); assert.equal(result.status, 0, result.stderr)
  result = native("--ui", "--before", "native.json"); assert.equal(result.status, 0, result.stderr)
  const expected = JSON.parse(readFileSync(join(dir, "node.json"), "utf8"))
  const actual = JSON.parse(readFileSync(join(dir, "native.json"), "utf8"))
  assert.deepEqual(actual, expected, "snapshot capture")
  assert.deepEqual(actual.files["page.html"].links, ["/a", "/route"])
  assert.equal(native("--ui", "--before", "native.json").status, 2, "never overwrite")
  writeFileSync(join(dir, "page.html"), '<html lang="en"><a href="/a">a</a><input id="email"><button onClick={save}>Save now</button></html>')
  writeFileSync(join(dir, "moved.html"), '<h1>Hello world</h1><input aria-label="Name">')
  for (const format of ["json", "sarif", "agent", "text"]) {
    const a = native("--ui", "--kept", "node.json", "--format", format)
    const b = node("--ui", "--kept", "node.json", "--format", format)
    assert.equal(a.status, b.status, `${format} exit ${a.stderr}`); assert.equal(a.stdout, b.stdout, `${format} output`)
  }
  const findings = JSON.parse(native("--ui", "--kept", "node.json", "--format", "json").stdout).diagnostics
  assert.ok(findings.some((f) => f.ruleId === "ui/wiring-lost"))
  writeFileSync(join(dir, ".stop-ai-slop.yaml"), "harnessRules:\n  ui/wiring-lost: off\nexcludePaths:\n  - skip\n")
  result = native("--ui", "--kept", "node.json", "--format", "json")
  assert.ok(JSON.parse(result.stdout).diagnostics.every((f) => !f.code?.value?.includes("ui/wiring-lost")))
  writeFileSync(join(dir, "large.html"), Buffer.alloc(8 * 1024 * 1024 + 1, 65))
  assert.equal(native("--ui", "--before", "too-big.json").status, 2); rmSync(join(dir, "large.html"))
  for (const bad of ['{}', '{"version":1,"files":{"x":{"rel":"x","links":[4],"fields":[],"headings":[],"buttons":[],"handlers":{}}}}', '{"version":2,"files":{}}', '{bad']) {
    writeFileSync(join(dir, "invalid.json"), bad); assert.equal(native("--ui", "--kept", "invalid.json").status, 2)
  }
  for (const args of [["--before", "x"], ["--ui", "--before", "x", "--kept", "node.json"], ["--ui", "--before", "../outside"], ["--ui", "--kept", "../outside"], ["--ui", "--before", "x", "--staged"], ["--ui", "--before", "x", "--format", "json"]]) assert.equal(native(...args).status, 2, args.join(" "))
  if (process.platform !== "win32") {
    const badName = Buffer.concat([Buffer.from(`${dir}/`), Buffer.from([0xff]), Buffer.from(".html")])
    let supportsInvalidName = true
    try { writeFileSync(badName, "<a href='/x'>x</a>") } catch (error) {
      if (!["EILSEQ", "EINVAL"].includes(error.code)) throw error
      supportsInvalidName = false
      console.log(`native UI snapshots: invalid UTF-8 filename test skipped (filesystem ${error.code})`)
    }
    if (supportsInvalidName) {
      try { assert.equal(native("--ui", "--before", "non-utf.json").status, 2) } finally { rmSync(badName) }
    }
    symlinkSync(join(dir, "node.json"), join(dir, "linked.json")); assert.equal(native("--ui", "--kept", "linked.json").status, 2)
    symlinkSync(join(dir, "skip"), join(dir, "linked-dir")); assert.equal(native("--ui", "--before", "linked-dir/new.json").status, 2)
    symlinkSync(join(dir, "page.html"), join(dir, "linked.html")); assert.equal(native("--ui", "--before", "new.json").status, 2)
    assert.equal(native("--ui", "linked-dir/skipped.html", "--before", "new.json").status, 2, "explicit path may not traverse symlink parent")
  }
  console.log("native UI snapshots: capture/compare parity in four formats, moved wiring, config and fail-closed checks passed")
} finally { rmSync(dir, { recursive: true, force: true }) }
