#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
const parent = mkdtempSync(join(tmpdir(), "slop-ui-security-")), cli = resolve("skill/scripts/scan.mjs")
const env = { ...process.env, STOP_AI_SLOP_LANG: "en", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete env[key]
function run(root, ...args) { const r = spawnSync(process.execPath, [cli, "--ui", ...args, "page.html"], { cwd:root, env, encoding:"utf8", timeout:15000 }); assert.equal(r.error, undefined, r.error?.message); return r }
function root(name) { const p=join(parent,name); mkdirSync(p); writeFileSync(join(p,"page.html"), '<html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><a href="/a">a</a></html>'); return p }
try {
  const normal = root("normal"), target = join(normal,"snap.json")
  assert.equal(run(normal,"--before","snap.json").status,0)
  assert.equal(run(normal,"--kept","snap.json").status,0)
  writeFileSync(join(normal,"page.html"),'<html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><a href="/b">b</a></html>')
  const changed = run(normal,"--kept","snap.json"); assert.equal(changed.status,1); assert.match(changed.stdout,/ui\/wiring-lost/)
  assert.equal(run(normal,"--before","snap.json").status,0)
  for (const [index,bad] of ['{}','{"version":1,"files":{"x":{"rel":"x","links":[4],"fields":[],"headings":[],"buttons":[],"handlers":{}}}}','{"version":1,"version":1,"files":{}}', '{"version":1,"files":null}', '{bad'].entries()) {
    const p = root(`invalid-${index}`); writeFileSync(join(p,"snap.json"),bad); assert.equal(run(p,"--kept","snap.json").status,2)
    assert.equal(run(p,"--before","snap.json").status,2); assert.equal(readFileSync(join(p,"snap.json"),"utf8"),bad)
  }
  const kinds = ["large","invalid","nul","directory",...(process.platform === "win32" ? [] : ["fifo","symlink","hardlink","readonly"])]
  for (const kind of kinds) for (const surface of ["snapshot","tokens"]) {
    const p=root(`${kind}-${surface}`), file=join(p,surface === "snapshot" ? "snap.json" : "tokens.css"), foreign=join(p,"foreign"); writeFileSync(foreign,"foreign")
    if (kind === "large") writeFileSync(file,"x".repeat(4*1024*1024+1))
    else if (kind === "invalid") writeFileSync(file,Buffer.from([0xff]))
    else if (kind === "nul") writeFileSync(file,"x\0y")
    else if (kind === "directory") mkdirSync(file)
    else if (kind === "fifo") assert.equal(spawnSync("mkfifo",[file]).status,0)
    else if (kind === "symlink") symlinkSync(foreign,file)
    else if (kind === "hardlink") linkSync(foreign,file)
    else {writeFileSync(file,surface === "snapshot" ? '{"version":1,"files":{}}' : ":root { --color: red; }"); chmodSync(file,0o444)}
    const before = kind === "fifo" || kind === "directory" ? null : readFileSync(file)
    if (surface === "snapshot") {
      if (kind !== "readonly") assert.equal(run(p,"--kept","snap.json").status,2,`${kind} read`)
      assert.equal(run(p,"--before","snap.json").status,2,`${kind} write`)
    } else if (kind !== "readonly") assert.equal(run(p).status,2,`${kind} token`)
    if (before) assert.deepEqual(readFileSync(file),before)
    assert.equal(readFileSync(foreign,"utf8"),"foreign")
  }
  const deep=root("deep-token"); writeFileSync(join(deep,"tokens.json"),'{"x":'.repeat(2000)+'"v"'+'}'.repeat(2000)); assert.equal(run(deep).status,0)
  const bytes = statSync(target).size; assert.ok(bytes > 0)
  console.log("UI snapshots and design inputs: bounded paths, strict structures and fail-closed CLI passed")
} finally {rmSync(parent,{recursive:true,force:true})}
