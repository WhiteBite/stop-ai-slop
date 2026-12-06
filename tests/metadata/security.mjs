#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { findNearestPackageJson, loadCargoDeps, loadGoRequires, loadPythonDeps } from "../../skill/scripts/src/drift/checks.mjs"
import { loadGoModule, loadTsConfigPaths } from "../../skill/scripts/src/arch/imports.mjs"
const root=mkdtempSync(join(tmpdir(),"slop-metadata-sec-")), cli=resolve("skill/scripts/scan.mjs")
const env={...process.env,STOP_AI_SLOP_LANG:"en",GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:process.platform === "win32" ? "NUL" : "/dev/null"}
for(const key of ["GIT_DIR","GIT_WORK_TREE","GIT_INDEX_FILE","GIT_COMMON_DIR"]) delete env[key]
const paths=["tsconfig.json","jsconfig.json","go.mod","pyproject.toml","requirements.txt","Cargo.toml","package.json"]
const call=(dir,path)=>path.endsWith("config.json")?loadTsConfigPaths(dir):path==="go.mod"?[loadGoModule(dir),loadGoRequires(dir)]:path==="Cargo.toml"?loadCargoDeps(dir):path==="package.json"?findNearestPackageJson(dir,"main.js"):loadPythonDeps(dir)
try {
  const normal=join(root,"normal"); mkdirSync(normal)
  writeFileSync(join(normal,"tsconfig.json"),'{"compilerOptions":{"baseUrl":".","paths":{"@/*":["src/*"]}}}')
  writeFileSync(join(normal,"go.mod"),'module example.org/app\nrequire example.org/dep v1.0.0\n')
  writeFileSync(join(normal,"pyproject.toml"),'dependencies = ["requests>=2"]\n')
  writeFileSync(join(normal,"requirements.txt"),'flask>=2\n')
  writeFileSync(join(normal,"Cargo.toml"),'[dependencies]\nserde = "1"\n')
  writeFileSync(join(normal,"package.json"),'{"dependencies":{"express":"1"}}')
  assert.equal(loadTsConfigPaths(normal).entries[0].prefix,"@/");assert.equal(loadGoModule(normal),"example.org/app");assert.deepEqual(loadGoRequires(normal).requires,["example.org/dep"])
  assert.ok(loadPythonDeps(normal).deps.has("requests"));assert.ok(loadPythonDeps(normal).deps.has("flask"));assert.ok(loadCargoDeps(normal).crates.has("serde"));assert.equal(findNearestPackageJson(normal,"main.js").length,1)
  assert.equal(findNearestPackageJson(normal,"../elsewhere/main.js").length,0)
  const kinds=["invalid","nul","large","directory",...(process.platform === "win32" ? [] : ["fifo","symlink","hardlink"])]
  for(const path of paths) for(const kind of kinds){
    const dir=join(root,`${paths.indexOf(path)}-${kind}`);mkdirSync(dir); const target=join(dir,path),foreign=join(dir,"foreign")
    writeFileSync(foreign,"preserve\n")
    if(kind==="invalid")writeFileSync(target,Buffer.from([0xff]));else if(kind==="nul")writeFileSync(target,"abc\0def");else if(kind==="large")writeFileSync(target,Buffer.alloc(4*1024*1024+1,65));else if(kind==="directory")mkdirSync(target);else if(kind==="fifo")assert.equal(spawnSync("mkfifo",[target]).status,0);else if(kind==="symlink")symlinkSync(foreign,target);else linkSync(foreign,target)
    assert.throws(()=>call(dir,path),undefined,`${path} ${kind}`)
    assert.equal(readFileSync(foreign,"utf8"),"preserve\n")
    const files=path==="Cargo.toml"?["main.rs","use external::Thing;\n"]:["main.js","import x from 'external';\n"]
    writeFileSync(join(dir,files[0]),files[1])
    const modes=path.endsWith("config.json")||path==="go.mod"?["--arch","--drift"]:["--drift"]
    for(const mode of modes){const out=spawnSync(process.execPath,[cli,mode,files[0]],{cwd:dir,env,encoding:"utf8",timeout:10000});assert.equal(out.error,undefined,out.error?.message);assert.equal(out.status,2,`${mode} ${path} ${kind}: ${out.stdout} ${out.stderr}`)}
  }
  const broken=join(root,"mcp"); mkdirSync(broken); writeFileSync(join(broken,"main.js"),"import x from 'external';\n"); writeFileSync(join(broken,"go.mod"),Buffer.from([0xff]))
  const requests=[{jsonrpc:"2.0",id:99,method:"initialize",params:{protocolVersion:"2025-11-25"}},{jsonrpc:"2.0",method:"notifications/initialized"},{jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"slop_harness",arguments:{path:".",layer:"drift"}}},{jsonrpc:"2.0",id:2,method:"ping"}]
  const response=spawnSync(process.execPath,[cli,"--mcp"],{cwd:broken,env,encoding:"utf8",input:requests.map(JSON.stringify).join("\n")+"\n",timeout:10000})
  assert.equal(response.status,0,response.stderr); const replies=response.stdout.trim().split("\n").map(JSON.parse);assert.equal(replies.find((r) => r.id === 1).result.isError,true);assert.deepEqual(replies.find((r) => r.id === 2).result,{})
  const race=join(root,"race");mkdirSync(race);const file=join(race,"tsconfig.json");writeFileSync(file,'{"compilerOptions":{}}')
  const modulePath=resolve("skill/scripts/src/arch/imports.mjs"), injection=`
    const fs=require('node:fs'), {syncBuiltinESMExports}=require('node:module'); const [modulePath, root, target]=process.argv.slice(1), open=fs.openSync; let hit=false;
    fs.openSync=function(p,...a){if(p===target&&!hit){hit=true; const fd=open(target,'w'); try {fs.writeFileSync(fd,'changed')} finally {fs.closeSync(fd)}}return open.call(this,p,...a)};
    syncBuiltinESMExports(); import(require('node:url').pathToFileURL(modulePath).href).then(({loadTsConfigPaths})=>{try{loadTsConfigPaths(root);process.exit(1)}catch(e){if(!hit||!/changed/.test(e.message)){console.error(e);process.exit(2)}}});`
  const injected=spawnSync(process.execPath,["-e",injection,modulePath,race,file],{cwd:race,env,encoding:"utf8",timeout:10000});assert.equal(injected.status,0,injected.stderr)
  const malformed=join(root,"malformed");mkdirSync(malformed);writeFileSync(join(malformed,"tsconfig.json"),"{bad");writeFileSync(join(malformed,"package.json"),"{bad")
  assert.deepEqual(loadTsConfigPaths(malformed),{baseUrl:".",entries:[]});assert.deepEqual(findNearestPackageJson(malformed,"a.js"),[])
  console.log("architecture and drift metadata: bounded reads, hostile paths and CLI failure passed")
} finally {rmSync(root,{recursive:true,force:true})}
