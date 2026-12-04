#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"
const root=mkdtempSync(join(tmpdir(),"slop-native-payload-")), native=resolve(process.argv[2] ?? "target/release/stop-ai-slop"), scanner=resolve("skill/scripts/scan.mjs"), launcher=resolve("skill/scripts/pre-tool-native.sh"), state=join(root,"state.json")
const env={...process.env,STOP_AI_SLOP_LANG:"en",STOP_AI_SLOP_STATE:state,STOP_AI_SLOP_NATIVE_BIN:native}
for(const key of ["GIT_DIR","GIT_WORK_TREE","GIT_INDEX_FILE","GIT_COMMON_DIR"]) delete env[key]
function run(cmd,args,input){const r=spawnSync(cmd,args,{cwd:root,env,input,encoding:"utf8",timeout:20000,maxBuffer:8*1024*1024});assert.equal(r.error,undefined,r.error?.message);assert.equal(r.signal,null);return r}
try {
  const bad=['{bad','{"x":1,"x":2}','{"x":1,"\\u0078":2}','{"a":{"x":1,"x":2}}','{"x":"\\ud800","x":"ok"}','{"x":"\\u0000"}','{"x":1e999}','{"a":'+'['.repeat(64)+'0'+']'.repeat(64)+'}','{"a":['+'0,'.repeat(100000)+'0]}',Buffer.from([0xff]),Buffer.from([0x7b,0,0x7d]),Buffer.alloc(4*1024*1024+1,65)]
  for(const input of bad){
    for(const flag of ["--pre-tool-native","--prompt-guard-native","--stop-check-native"]){const r=run(native,[flag],input);assert.equal(r.status,75,`${flag}: ${String(input).slice(0,100)} ${r.stderr}`);assert.equal(r.stdout,"");assert.equal(r.stderr,"")}
    const node=run(process.execPath,[scanner,"--pre-tool"],input); assert.equal(node.status,2)
    const post=run(native,["--stdin-path"],input);assert.equal(post.status,2)
    if(process.platform!=="win32") {const wrapped=run("sh",[launcher],input);assert.equal(wrapped.status,2,wrapped.stderr);assert.equal(wrapped.stdout,node.stdout)}
    assert.equal(existsSync(state),false)
  }
  for(const input of ["null","[]","42",'"x"']){assert.equal(run(native,["--pre-tool-native"],input).status,75);assert.equal(run(native,["--stdin-path"],input).status,2)}
  const t=join(root,"transcript.jsonl")
  for(const text of ["not json\n","[]\n",'{"command":"git push -f","command":"true"}\n','{"message":"\\u0000"}\n']){
    writeFileSync(t,text);const payload=JSON.stringify({transcript_path:t});assert.equal(run(native,["--stop-check-native"],payload).status,75);assert.equal(run(process.execPath,[scanner,"--stop-check"],payload).status,2);assert.equal(readFileSync(t,"utf8"),text)
  }
  assert.equal(run(native,["--prompt-guard-native"],'{"prompt":"compare options","x":{"a":1},"y":{"a":2}}').status,0)
  console.log("native hook JSON: ambiguous input delegates, stdin-path rejects and transcripts fail closed")
} finally {rmSync(root,{recursive:true,force:true})}
