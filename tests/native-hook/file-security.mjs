#!/usr/bin/env node
import assert from "node:assert/strict"
import {spawnSync} from "node:child_process"
import {linkSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from "node:fs"
import {join,resolve} from "node:path"
import {tmpdir} from "node:os"
const native=resolve(process.argv[2]??"target/release/stop-ai-slop"),root=mkdtempSync(join(tmpdir(),"slop-native-files-"))
const payload=JSON.stringify({tool_name:"Write",tool_input:{file_path:"source.ts",content:"// one\n// two\n"}})
const patch=JSON.stringify({tool_name:"apply_patch",tool_input:{patch:"*** Begin Patch\n*** Update File: source.ts\n+// one\n+// two\n*** End Patch"}})
const launch=(cwd,args,input)=>{const r=spawnSync(native,args,{cwd,input,encoding:"utf8",timeout:10000,env:{...process.env,STOP_AI_SLOP_NO_BREAKER:"1"}});assert.equal(r.error,undefined,r.error?.message);assert.equal(r.signal,null);return r}
try {
 if(process.platform!=="win32") for(const target of ["config","attributes","source","transcript"]) for(const kind of ["fifo","symlink","hardlink","directory","oversize"]){
  const dir=join(root,`${target}-${kind}`);mkdirSync(dir);const foreign=join(dir,"foreign");writeFileSync(foreign,"foreign\n")
  const file=join(dir,target==="config"?".stop-ai-slop.yaml":target==="attributes"?".gitattributes":target==="source"?"source.ts":"transcript")
  if(kind==="fifo")assert.equal(spawnSync("mkfifo",[file]).status,0)
  if(kind==="symlink")symlinkSync(foreign,file)
  if(kind==="hardlink")linkSync(foreign,file)
  if(kind==="directory")mkdirSync(file)
  if(kind==="oversize")writeFileSync(file,"x".repeat(4*1024*1024+1))
  const args=target==="transcript"?["--stop-check-native"]:["--pre-tool-native"]
  const input=target==="transcript"?JSON.stringify({transcript_path:file}):target==="source"?patch:payload
  const r=launch(dir,args,input);assert.equal(r.status,2,`${target}/${kind}: ${r.stderr}`);assert.match(r.stderr,/could not evaluate this payload/);assert.equal(readFileSync(foreign,"utf8"),"foreign\n")
 }
 for(const [name,content] of [[".stop-ai-slop.yaml",Buffer.from([0xff])],[".stop-ai-slop.yaml",Buffer.from([0])],[".gitattributes",Buffer.from([0xff])],[".gitattributes",Buffer.from([0])],[".gitattributes",Buffer.from("x".repeat(513)+" linguist-generated\n")],[".gitattributes",Buffer.from("*.ts linguist-generated\n".repeat(1025))]]){
  const dir=join(root,`bad-${Math.random()}`);mkdirSync(dir);writeFileSync(join(dir,name),content);assert.equal(launch(dir,["--pre-tool-native"],payload).status,2)
 }
 console.log("native hook file inputs: bounded snapshots and unsafe-path delegation passed")
} finally {rmSync(root,{recursive:true,force:true})}
