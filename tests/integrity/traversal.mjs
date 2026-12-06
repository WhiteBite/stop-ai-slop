#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { collectSupplyChainFiles } from "../../skill/scripts/src/integrity/security.mjs"
const root = mkdtempSync(join(tmpdir(),"slop-integrity-walk-")), cli = resolve("skill/scripts/scan.mjs"), mod = resolve("skill/scripts/src/integrity/security.mjs")
const env = {...process.env, STOP_AI_SLOP_LANG:"en", GIT_CONFIG_NOSYSTEM:"1", GIT_CONFIG_GLOBAL:process.platform === "win32" ? "NUL" : "/dev/null"}
for (const key of ["GIT_DIR","GIT_WORK_TREE","GIT_INDEX_FILE","GIT_COMMON_DIR"]) delete env[key]
try {
  const normal=join(root,"normal"); mkdirSync(normal)
  for (const d of [".claude",".github",".hidden","node_modules","sub","skip"]) mkdirSync(join(normal,d))
  for (const f of [".claude/settings.json",".github/copilot-instructions.md",".hidden/AGENTS.md","node_modules/AGENTS.md","sub/README.md","skip/AGENTS.md","AGENTS.md"]) writeFileSync(join(normal,f),"hello\n")
  const result=collectSupplyChainFiles([".","sub"],normal,["skip"])
  assert.deepEqual(result,[".claude/settings.json",".github/copilot-instructions.md","AGENTS.md","sub/README.md"].map((p)=>join(normal,p)).sort())
  assert.deepEqual(collectSupplyChainFiles([".hidden"],normal),[join(normal,".hidden/AGENTS.md")])
  assert.throws(()=>collectSupplyChainFiles(["missing"],normal),/ENOENT/)
  assert.throws(()=>collectSupplyChainFiles(Array(10001).fill("."),normal),/10000 paths/)
  if (process.platform !== "win32") {
    symlinkSync(join(normal,"sub"),join(normal,"link")); assert.throws(()=>collectSupplyChainFiles(["link"],normal),/symlink/)
    symlinkSync(join(normal,"AGENTS.md"),join(normal,"sub","AGENTS.md"))
    const out=spawnSync(process.execPath,[cli,"--integrity","sub"],{cwd:normal,env,encoding:"utf8",timeout:10000})
    assert.equal(out.status,2,out.stderr); assert.match(out.stderr,/symlink/)
  }
  const deep=join(root,"deep"); mkdirSync(deep); let dir=deep
  for(let i=0;i<65;i++){dir=join(dir,"d");mkdirSync(dir)}
  assert.throws(()=>collectSupplyChainFiles(["."],deep),/depth 64/)
  const out=spawnSync(process.execPath,[cli,"--integrity"],{cwd:deep,env,encoding:"utf8",timeout:15000})
  assert.equal(out.error,undefined,out.error?.message); assert.equal(out.status,2); assert.match(out.stderr,/depth 64/)
  const request = [{jsonrpc:"2.0",id:99,method:"initialize",params:{protocolVersion:"2025-11-25"}},{jsonrpc:"2.0",method:"notifications/initialized"},{jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"slop_harness",arguments:{path:".",layer:"integrity"}}},{jsonrpc:"2.0",id:2,method:"ping"}]
  const mcp=spawnSync(process.execPath,[cli,"--mcp"],{cwd:deep,env,encoding:"utf8",input:request.map(JSON.stringify).join("\n")+"\n",timeout:15000})
  assert.equal(mcp.status,0,mcp.stderr); const replies=mcp.stdout.trim().split("\n").map(JSON.parse); assert.equal(replies.find((r) => r.id === 1).result.isError,true); assert.deepEqual(replies.find((r) => r.id === 2).result,{})
  const inject=`
    const fs = require('node:fs'), {syncBuiltinESMExports} = require('node:module'); const [mod, root, mode]=process.argv.slice(1); let n=0, closed=false;
    const open=fs.opendirSync; fs.opendirSync=function(path,...args) { if(path!==root)return open.call(this,path,...args); if(mode==='open')throw new Error('denied'); return {readSync(){if(mode==='read')throw new Error('injected read'); n++; return {name: mode==='selected' ? 'README.'+n+'.md' : 'x'+n+'.txt',isDirectory(){return false}}},closeSync(){closed=true}} };
    syncBuiltinESMExports(); import(require('node:url').pathToFileURL(mod).href).then(({collectSupplyChainFiles})=>{try{collectSupplyChainFiles(['.'],root);process.exit(1)}catch(e){if((mode!=='open'&&!closed)||!/denied|injected read|100000|10000/.test(e.message)){console.error(e);process.exit(2)}}});`
  for(const mode of ["open","read","selected","entries"]){const p=spawnSync(process.execPath,["-e",inject,mod,normal,mode],{env,encoding:"utf8",timeout:15000});assert.equal(p.error,undefined,p.error?.message);assert.equal(p.status,0,`${mode}: ${p.stderr}`)}
  console.log("integrity traversal: hidden adapters, bounds, symlinks and injected errors passed")
} finally {rmSync(root,{recursive:true,force:true})}
