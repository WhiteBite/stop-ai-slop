#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { checkBrokenDocRefs } from "../../skill/scripts/src/drift/checks.mjs"
import { readBenchHistory, saveBenchHistory } from "../../skill/scripts/src/ops/bench.mjs"
import { mineAuditLog } from "../../skill/scripts/src/ops/detbench.mjs"
const root=mkdtempSync(join(tmpdir(),"slop-diag-security-")), cli=resolve("skill/scripts/scan.mjs"), mod=resolve("skill/scripts/src/drift/checks.mjs")
const env={...process.env,STOP_AI_SLOP_LANG:"en",GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:process.platform === "win32"?"NUL":"/dev/null"}
for(const key of ["GIT_DIR","GIT_WORK_TREE","GIT_INDEX_FILE","GIT_COMMON_DIR"])delete env[key]
function run(dir,...args){const out=spawnSync(process.execPath,[cli,...args],{cwd:dir,env,encoding:"utf8",timeout:15000});assert.equal(out.error,undefined,out.error?.message);return out}
try {
  const diff=join(root,"diff");mkdirSync(diff)
  writeFileSync(join(diff,"old.mjs"),"import {writeFileSync} from 'node:fs'; writeFileSync('imported','yes'); export const value = x => x;\n")
  writeFileSync(join(diff,"new.mjs"),"export const value = x => x;\n")
  const args=["--diff-test","--old","old.mjs#value","--new","new.mjs#value","--cases","cases.json"]
  const cases=join(diff,"cases.json"), foreign=join(diff,"foreign");writeFileSync(foreign,"outside")
  const fixtures=[["invalid",Buffer.from([0xff])],["nul",Buffer.from('["a\0b"]')],["duplicate",Buffer.from('[{"x":1,"x":2}]')],["depth",Buffer.from('['.repeat(66)+'0'+']'.repeat(66))],["count",Buffer.from('['+Array(10001).fill("1").join(",")+']')],["large",Buffer.alloc(4*1024*1024+1,65)],["malformed",Buffer.from('{bad')]]
  for(const [name,data] of fixtures){writeFileSync(cases,data);const out=run(diff,...args);assert.equal(out.status,2,`${name}: ${out.stderr}`);assert.equal(existsSync(join(diff,"imported")),false);assert.deepEqual(readFileSync(cases),data)}
  rmSync(cases)
  const kinds=["missing","directory",...(process.platform==="win32"?[]:["fifo","symlink","hardlink"])]
  for(const kind of kinds){if(kind==="directory")mkdirSync(cases);else if(kind==="fifo")assert.equal(spawnSync("mkfifo",[cases]).status,0);else if(kind==="symlink")symlinkSync(foreign,cases);else if(kind==="hardlink")linkSync(foreign,cases)
    const out=run(diff,...args);assert.equal(out.status,2,kind);assert.equal(existsSync(join(diff,"imported")),false);assert.equal(readFileSync(foreign,"utf8"),"outside");if(kind!=="missing")rmSync(cases,{recursive:true,force:true})}
  writeFileSync(cases,'[[1],["hi"],[null]]');assert.equal(run(diff,...args).status,0);assert.equal(readFileSync(join(diff,"imported"),"utf8"),"yes")
  const hist=join(root,"bench-history.json"), empty=readBenchHistory(hist)
  assert.equal(empty.input,null);saveBenchHistory(hist,empty.input,{"r/x":{"rule":2}});assert.equal(readBenchHistory(hist).history["r/x"].rule,2)
  const original=readBenchHistory(hist); writeFileSync(hist,'{"r/x":{"rule":3}}')
  assert.throws(()=>saveBenchHistory(hist,original.input,{"r/x":{"rule":4}}),/changed/);assert.equal(readFileSync(hist,"utf8"),'{"r/x":{"rule":3}}')
  for(const bad of ['[]','{"x":-1}','{"repo":{"rule":-1}}','{"repo":{},"repo":{}}','{bad']){writeFileSync(hist,bad);assert.throws(()=>readBenchHistory(hist));assert.equal(readFileSync(hist,"utf8"),bad)}
  const log=join(root,"audit.jsonl");writeFileSync(log,JSON.stringify({ts:"2026-01-01",verdict:"blocked",filePath:"src/a.ts",findings:[{rule:"multi-line-comment",text:"hello"}]})+"\n")
  assert.equal(mineAuditLog(log)[0].file,"a.ts")
  for(const bad of [Buffer.from([0xff]),Buffer.from('{bad}\n'),Buffer.from('{"x":1,"x":2}\n'),Buffer.from('{"ts":"now"}')]){writeFileSync(log,bad);assert.throws(()=>mineAuditLog(log));assert.deepEqual(readFileSync(log),bad)}
  const gen=resolve("skill/scripts/gen-detbench.mjs"), committed=resolve("detbench-corpus.json"), before=readFileSync(committed)
  const generator=spawnSync(process.execPath,[gen,"--write"],{cwd:root,env:{...env,STOP_AI_SLOP_LOG:log},encoding:"utf8",timeout:10000})
  assert.equal(generator.status,2,generator.stderr);assert.deepEqual(readFileSync(committed),before)
  if(process.platform!=="win32"){
    rmSync(hist);symlinkSync(foreign,hist);assert.throws(()=>readBenchHistory(hist),/symlink/)
    const bench=run(root,"--bench-write");assert.equal(bench.status,2,bench.stderr);assert.equal(readFileSync(foreign,"utf8"),"outside")
    rmSync(log);assert.equal(spawnSync("mkfifo",[log]).status,0);assert.throws(()=>mineAuditLog(log))
  }
  const docs=join(root,"docs-test");mkdirSync(docs);mkdirSync(join(docs,"docs"));mkdirSync(join(docs,"src"))
  writeFileSync(join(docs,"AGENTS.md"),"See [doc](docs/guide.md#present) and `src/a.js#value`.\n")
  writeFileSync(join(docs,"docs/guide.md"),"# Present\n");writeFileSync(join(docs,"src/a.js"),"const value = 1\n")
  assert.equal(checkBrokenDocRefs(docs).length,0)
  writeFileSync(join(docs,"AGENTS.md"),"See [doc](docs/guide.md#missing).\n");assert.equal(checkBrokenDocRefs(docs).length,1)
  if(process.platform!=="win32"){
    rmSync(join(docs,"docs"),{recursive:true});symlinkSync(diff,join(docs,"docs"));assert.throws(()=>checkBrokenDocRefs(docs),/symlink/)
    writeFileSync(join(docs,"main.js"),"const x = 1\n");const out=run(docs,"--drift","main.js");assert.equal(out.status,2);assert.match(out.stderr,/symlink/)
    const requests=[{jsonrpc:"2.0",id:99,method:"initialize",params:{protocolVersion:"2025-11-25"}},{jsonrpc:"2.0",method:"notifications/initialized"},{jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"slop_harness",arguments:{path:".",layer:"drift"}}},{jsonrpc:"2.0",id:2,method:"ping"}]
    const response=spawnSync(process.execPath,[cli,"--mcp"],{cwd:docs,env,encoding:"utf8",input:requests.map(JSON.stringify).join("\n")+"\n",timeout:15000})
    assert.equal(response.status,0,response.stderr);const replies=response.stdout.trim().split("\n").map(JSON.parse);assert.equal(replies.find((r) => r.id === 1).result.isError,true);assert.deepEqual(replies.find((r) => r.id === 2).result,{})
  }
  const fakeDir=join(root,"fake");mkdirSync(fakeDir);writeFileSync(join(fakeDir,"AGENTS.md"),"hello\n")
  const injection=`
    const fs=require('node:fs'), {syncBuiltinESMExports}=require('node:module'), [modulePath, root, mode]=process.argv.slice(1), original=fs.opendirSync; let count=0, closed=false;
    fs.opendirSync=function(path,...args){if(path!==root)return original.call(this,path,...args);if(mode==='open')throw new Error('denied');return{readSync(){if(mode==='read')throw new Error('injected read');count++;return{name:'dir'+count,isDirectory(){return true}}},closeSync(){closed=true}}};
    syncBuiltinESMExports();import(require('node:url').pathToFileURL(modulePath).href).then(({checkBrokenDocRefs})=>{try{checkBrokenDocRefs(root);process.exit(1)}catch(e){if((mode!=='open'&&!closed)||!/denied|injected read|100000/.test(e.message)){console.error(e);process.exit(2)}}});`
  for(const mode of ["open","read","entries"]){const out=spawnSync(process.execPath,["-e",injection,mod,fakeDir,mode],{cwd:fakeDir,env,encoding:"utf8",timeout:15000});assert.equal(out.status,0,`${mode}: ${out.stderr}`)}
  mkdirSync(join(fakeDir,"docs"))
  const selectedInjection=`
    const fs=require('node:fs'), {syncBuiltinESMExports}=require('node:module'), [modulePath, root]=process.argv.slice(1), target=require('node:path').join(root,'docs'), original=fs.opendirSync;let count=0,closed=false;
    fs.opendirSync=function(path,...args){if(path!==target)return original.call(this,path,...args);return{readSync(){return{name:'file'+(++count)+'.md',isFile(){return true}}},closeSync(){closed=true}}};
    syncBuiltinESMExports();import(require('node:url').pathToFileURL(modulePath).href).then(({checkBrokenDocRefs})=>{try{checkBrokenDocRefs(root);process.exit(1)}catch(e){if(!closed||!/10000/.test(e.message)){console.error(e);process.exit(2)}}});`
  const selected=spawnSync(process.execPath,["-e",selectedInjection,mod,fakeDir],{cwd:fakeDir,env,encoding:"utf8",timeout:15000});assert.equal(selected.status,0,selected.stderr)
  console.log("diagnostics: bounded diff cases, preflight and documentation traversal passed")
} finally {rmSync(root,{recursive:true,force:true})}
