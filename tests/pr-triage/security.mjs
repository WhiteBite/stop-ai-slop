#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"
const root = mkdtempSync(join(tmpdir(), "slop-triage-security-")), runner = resolve("skill/scripts/pr-triage.mjs")
const env = { ...process.env, STOP_AI_SLOP_LANG:"en" }
const run = (path) => { const out = spawnSync(process.execPath,[runner,"HEAD","text","false","false",path],{cwd:root,env,encoding:"utf8",timeout:12000}); assert.equal(out.error,undefined,out.error?.message); return out }
try {
  const event = join(root,"event.json"), foreign = join(root,"foreign")
  writeFileSync(foreign,JSON.stringify({pull_request:{body:"preserve"}}))
  for (const [name, value] of [["invalid",Buffer.from([0xff])],["nul",Buffer.from('{"pull_request":{"body":"hi\0"}}')],["large",Buffer.alloc(4*1024*1024+1,65)],["malformed",Buffer.from('{bad')]]) {
    writeFileSync(event,value); const out=run(event); assert.equal(out.status,2,name); assert.match(out.stderr,/pr-triage:/); assert.deepEqual(readFileSync(event),value)
  }
  rmSync(event)
  assert.equal(run(event).status,2)
  if (process.platform !== "win32") {
    for (const kind of ["fifo","symlink","hardlink","directory"]) {
      if (kind === "fifo") assert.equal(spawnSync("mkfifo",[event]).status,0)
      else if (kind === "symlink") symlinkSync(foreign,event)
      else if (kind === "hardlink") linkSync(foreign,event)
      else mkdirSync(event)
      const out=run(event); assert.equal(out.status,2,kind); assert.equal(readFileSync(foreign,"utf8"),JSON.stringify({pull_request:{body:"preserve"}})); rmSync(event,{recursive:true,force:true})
    }
  }
  writeFileSync(event,JSON.stringify({pull_request:{body:"hello"}}))
  const injection = `
    const cp = require('node:child_process'), {syncBuiltinESMExports} = require('node:module');
    const [runner, event] = process.argv.slice(1); let calls = 0;
    cp.spawnSync = (cmd, args, opts) => {
      calls++;
      if (cmd !== process.execPath || opts.timeout !== 120000 || opts.killSignal !== 'SIGKILL' || opts.maxBuffer !== 64 * 1024 * 1024) throw new Error('unbounded triage process');
      const error = new Error('injected timeout'); error.code = 'ETIMEDOUT'; return {error, status:null, stdout:'', stderr:''};
    };
    syncBuiltinESMExports(); process.argv = [process.execPath, runner, 'HEAD', 'text', 'false', 'false', event];
    process.on('exit', () => { if (calls !== 4 || process.exitCode !== 2) process.exitCode = 9 });
    import(require('node:url').pathToFileURL(runner).href);`
  const fake=spawnSync(process.execPath,["-e",injection,runner,event],{cwd:root,env,encoding:"utf8",timeout:12000})
  assert.equal(fake.error,undefined,fake.error?.message); assert.equal(fake.status,2,fake.stderr); assert.equal((fake.stderr.match(/injected timeout/g) ?? []).length,4)
  console.log("PR triage: bounded event reads and child timeout failures passed")
} finally {rmSync(root,{recursive:true,force:true})}
