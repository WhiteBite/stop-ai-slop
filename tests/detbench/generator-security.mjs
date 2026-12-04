#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, copyFileSync, cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"
const root=mkdtempSync(join(tmpdir(),"slop-detgen-")), scripts=join(root,"skill/scripts"), generator=join(scripts,"gen-detbench.mjs"), corpus=join(root,"detbench-corpus.json"), log=join(root,"audit.jsonl"), foreign=join(root,"foreign")
const env={...process.env,STOP_AI_SLOP_LOG:log,STOP_AI_SLOP_LANG:"en"}; delete env.NODE_OPTIONS;delete env.NODE_PATH
const run=(mode)=>{const out=spawnSync(process.execPath,[generator,mode],{cwd:root,env,encoding:"utf8",timeout:20000});assert.equal(out.error,undefined,out.error?.message);return out}
try {
  mkdirSync(join(root,"skill"));cpSync(resolve("skill/scripts"),scripts,{recursive:true})
  copyFileSync(resolve("detbench-corpus.json"),corpus); writeFileSync(foreign,"preserve")
  assert.equal(run("--check").status,0);const original=readFileSync(corpus); assert.equal(run("--normalize").status,0);assert.deepEqual(readFileSync(corpus),original)
  writeFileSync(log,JSON.stringify({ts:"2026-01-01",verdict:"blocked",filePath:"src/a.ts",findings:[{rule:"multi-line-comment",text:"// explanation"}]})+"\n")
  assert.equal(run("--write").status,0);assert.ok(Array.isArray(JSON.parse(readFileSync(corpus,"utf8"))))
  const cases=[["utf8",Buffer.from([0xff])],["nul",Buffer.from("[\0]")],["malformed",Buffer.from("{bad")],["duplicate",Buffer.from('[{"file":"x.ts","file":"y.ts","rule":"multi-line-comment","lines":[]}]')],["foreign",Buffer.from('[{"not":"a corpus"}]')],["large",Buffer.alloc(4*1024*1024+1,65)]]
  for(const [kind,data] of cases){writeFileSync(corpus,data);for(const mode of ["--write","--normalize","--check"]){const out=run(mode);assert.equal(out.status,2,`${kind} ${mode}: ${out.stderr}`);assert.deepEqual(readFileSync(corpus),data)}assert.equal(readFileSync(foreign,"utf8"),"preserve")}
  const kinds=["directory",...(process.platform === "win32"?[]:["fifo","symlink","hardlink","readonly"])]
  for(const kind of kinds){rmSync(corpus,{recursive:true,force:true});if(kind==="directory")mkdirSync(corpus);else if(kind==="fifo")assert.equal(spawnSync("mkfifo",[corpus]).status,0);else if(kind==="symlink")symlinkSync(foreign,corpus);else if(kind==="hardlink")linkSync(foreign,corpus);else {writeFileSync(corpus,"[]\n");chmodSync(corpus,0o444)}
    for(const mode of ["--write","--normalize"]){const out=run(mode);assert.equal(out.status,2,`${kind} ${mode}: ${out.stderr}`)}assert.equal(readFileSync(foreign,"utf8"),"preserve")
  }
  rmSync(corpus,{recursive:true,force:true});assert.equal(run("--check").status,1);assert.equal(run("--normalize").status,2);assert.equal(run("--write").status,0);assert.ok(existsSync(corpus))
  const inject=`
    const fs=require('node:fs'), {syncBuiltinESMExports}=require('node:module');const [script,target,mode]=process.argv.slice(1),open=fs.openSync,sync=fs.fsyncSync;let fd,hit=false;
    fs.openSync=function(p,...a){const tmp=typeof p==='string'&&/\\.detbench-corpus\\.json\\..*\\.tmp$/.test(p);if(tmp&&mode==='collision'){hit=true;const x=open(p,'wx');try{fs.writeFileSync(x,'foreign temp')}finally{fs.closeSync(x)}}const x=open.call(this,p,...a);if(tmp)fd=x;return x};
    fs.fsyncSync=function(x){if(x===fd&&mode==='change'){hit=true;fs.writeFileSync(target,'concurrent\\n')}if(x===fd&&mode==='appears'){hit=true;fs.writeFileSync(target,'appeared\\n')}return sync.call(this,x)};syncBuiltinESMExports();
    process.argv=[process.execPath,script,mode==='appears'?'--write':'--normalize'];process.on('exit',()=>{if(!hit||process.exitCode!==2)process.exitCode=9});import(require('node:url').pathToFileURL(script).href);`
  for(const mode of ["collision","change","appears"]){if(mode==="appears")rmSync(corpus);else writeFileSync(corpus,"[]\n");const out=spawnSync(process.execPath,["-e",inject,generator,corpus,mode],{cwd:root,env,encoding:"utf8",timeout:20000});assert.equal(out.status,2,`${mode}: ${out.stderr}`);assert.equal(readFileSync(corpus,"utf8"),mode==="change"?"concurrent\n":mode==="appears"?"appeared\n":"[]\n")
    const temps=readdirSync(root).filter(f=>f.startsWith(".detbench-corpus.json.")&&f.endsWith(".tmp"));if(mode==="collision"){assert.equal(temps.length,1);assert.equal(readFileSync(join(root,temps[0]),"utf8"),"foreign temp");rmSync(join(root,temps[0]))}else assert.equal(temps.length,0)
  }
  console.log("detbench generator: bounded corpus, hostile targets and optimistic writes passed")
} finally {rmSync(root,{recursive:true,force:true})}
