#!/usr/bin/env node
import assert from "node:assert/strict"
import {spawnSync} from "node:child_process"
import {chmodSync,linkSync,mkdirSync,mkdtempSync,readFileSync,rmSync,statSync,symlinkSync,writeFileSync} from "node:fs"
import {join,resolve} from "node:path"
import {tmpdir} from "node:os"
const root=mkdtempSync(join(tmpdir(),"slop-native-state-")),native=resolve(process.argv[2]??"target/release/stop-ai-slop"),launcher=resolve("skill/scripts/pre-tool-native.sh")
const payload=JSON.stringify({tool_name:"Write",tool_input:{file_path:"a.ts",content:"// one\n// two\n"}})
try {
  if(process.platform!=="win32"){
    for(const kind of ["fifo","symlink","hardlink","directory","readonly","large","invalid","duplicate","foreign","parent-symlink"]){
      const dir=join(root,kind);mkdirSync(dir);const foreign=join(dir,"foreign"),link=join(dir,"link"),parent=kind==="parent-symlink"?link:dir,state=join(parent,"state")
      writeFileSync(foreign,"foreign\n")
      if(kind==="fifo")assert.equal(spawnSync("mkfifo",[state]).status,0)
      else if(kind==="symlink")symlinkSync(foreign,state)
      else if(kind==="hardlink")linkSync(foreign,state)
      else if(kind==="directory")mkdirSync(state)
      else if(kind==="readonly"){writeFileSync(state,"{}\n");chmodSync(state,0o444)}
      else if(kind==="large")writeFileSync(state,"x".repeat(4*1024*1024+1))
      else if(kind==="invalid")writeFileSync(state,Buffer.from([0xff]))
      else if(kind==="duplicate")writeFileSync(state,'{"x":{},"x":{}}')
      else if(kind==="foreign")writeFileSync(state,"foreign\n")
      else {const other=join(dir,"other");mkdirSync(other);writeFileSync(join(other,"state"),"{}\n");symlinkSync(other,link)}
      const prior=kind==="fifo"||kind==="directory"?null:readFileSync(state)
      const env={...process.env,STOP_AI_SLOP_LANG:"en",STOP_AI_SLOP_STATE:state,STOP_AI_SLOP_NATIVE_BIN:native};delete env.STOP_AI_SLOP_NO_BREAKER
      const run=(cmd,args)=>{const r=spawnSync(cmd,args,{cwd:dir,env,input:payload,encoding:"utf8",timeout:10000});assert.equal(r.error,undefined,r.error?.message);return r}
      const direct=run(native,["--pre-tool-native"]);assert.equal(direct.status,2,`${kind}: ${direct.stderr}`);if(kind==="readonly")assert.match(direct.stderr,/state write failed/);else assert.match(direct.stderr,/could not evaluate this payload/)
      const wrapped=run("sh",[launcher]);assert.equal(wrapped.status,2,`${kind}: ${wrapped.stderr}`);assert.match(wrapped.stderr,/multi-line-comment/)
      assert.equal(readFileSync(foreign,"utf8"),"foreign\n");if(prior)assert.deepEqual(readFileSync(state),prior)
    }
    const dir=join(root,"normal");mkdirSync(dir);const state=join(dir,"state"),env={...process.env,STOP_AI_SLOP_LANG:"en",STOP_AI_SLOP_STATE:state};delete env.STOP_AI_SLOP_NO_BREAKER
    for(let i=0;i<3;i++){const r=spawnSync(native,["--pre-tool-native"],{cwd:dir,env,input:payload,encoding:"utf8",timeout:10000});assert.equal(r.status,2,r.stderr);assert.equal(r.stderr.includes("LOOP DETECTED"),i===2)}
    assert.equal(statSync(state).mode&0o777,0o600)
  }
  console.log("native breaker: bounded state, hostile targets and fallback preserve blocking")
} finally {rmSync(root,{recursive:true,force:true})}
