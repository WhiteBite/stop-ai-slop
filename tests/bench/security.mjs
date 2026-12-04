#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
const root=mkdtempSync(join(tmpdir(),"slop-bench-sec-")), mod=resolve("skill/scripts/src/ops/bench.mjs"), cache=join(root,"cache"), temp=join(root,"temp")
const env={...process.env,TMPDIR:temp,TMP:temp,TEMP:temp,STOP_AI_SLOP_BENCH_CACHE:cache,GIT_CONFIG_COUNT:"1",GIT_CONFIG_KEY_0:"core.hooksPath",GIT_CONFIG_VALUE_0:"foreign",GIT_DIR:"foreign",GIT_WORK_TREE:"foreign",STOP_AI_SLOP_LANG:"en"}
const sha="1".repeat(40)
try {
  mkdirSync(cache);mkdirSync(temp);mkdirSync(join(cache,"owner--repo"));writeFileSync(join(cache,"owner--repo","valuable"),"preserve")
  const injection=`
    const cp=require('node:child_process'), fs=require('node:fs'), path=require('node:path'), assert=require('node:assert/strict'), {syncBuiltinESMExports}=require('node:module');
    const [mod,root,cache,sha]=process.argv.slice(1);let commands=[],failure=false,wrong=false;
    cp.execFileSync=(command,args,options)=>{assert.equal(command,'git');assert.equal(options.timeout,120000);assert.equal(options.killSignal,'SIGKILL');assert.ok(args.includes('core.fsmonitor=false'));assert.ok(args.includes('protocol.file.allow=never'));assert.ok(args.some(x=>x.startsWith('core.hooksPath=')));assert.equal(options.env.GIT_CONFIG_NOSYSTEM,'1');assert.equal(options.env.GIT_TERMINAL_PROMPT,'0');assert.equal(options.env.GIT_CONFIG_COUNT,undefined);assert.equal(options.env.GIT_DIR,undefined);assert.equal(options.env.GIT_WORK_TREE,undefined);assert.ok(options.cwd.startsWith(root));commands.push(args);if(failure&&args.includes('fetch'))throw Error('injected fetch');if(args.includes('rev-parse'))return wrong?'0'.repeat(40):sha;return ''};
    syncBuiltinESMExports();import(require('node:url').pathToFileURL(mod).href).then((bench)=>{
      const first=bench.benchEnsureRepo('owner/repo',sha);assert.ok(first);assert.equal(commands.length,4);assert.ok(commands[0].includes('--template='));assert.ok(commands[1].includes('https://github.com/owner/repo'));assert.ok(commands[2].includes('--detach'));assert.equal(fs.readFileSync(path.join(cache,'owner--repo','valuable'),'utf8'),'preserve');
      assert.throws(()=>bench.disposeBenchRepo(cache),/not owned/);bench.disposeBenchRepo(first);assert.equal(fs.existsSync(first),false);
      const second=bench.benchEnsureRepo('owner/repo',sha);assert.ok(second);assert.notEqual(second,first);bench.disposeBenchRepo(second);
      for(const [repo,revision] of [['../evil',sha],['owner/..',sha],['owner/repo','-bad']]) assert.equal(bench.benchEnsureRepo(repo,revision),null);
      failure=true;assert.equal(bench.benchEnsureRepo('owner/repo',sha),null);failure=false;wrong=true;assert.equal(bench.benchEnsureRepo('owner/repo',sha),null);wrong=false;
      const swapped=bench.benchEnsureRepo('owner/repo',sha);fs.renameSync(swapped,swapped+'-old');fs.mkdirSync(swapped);fs.writeFileSync(path.join(swapped,'foreign'),'preserve');assert.throws(()=>bench.disposeBenchRepo(swapped),/changed/);assert.equal(fs.readFileSync(path.join(swapped,'foreign'),'utf8'),'preserve');
      console.log('mock bench lifecycle passed');
    }).catch(e=>{console.error(e);process.exitCode=1});`
  const mocked=spawnSync(process.execPath,["-e",injection,mod,temp,cache,sha],{cwd:root,env,encoding:"utf8",timeout:15000});assert.equal(mocked.error,undefined,mocked.error?.message);assert.equal(mocked.status,0,mocked.stderr);assert.equal(readFileSync(join(cache,"owner--repo","valuable"),"utf8"),"preserve")
  const full=join(root,"full"),fullTemp=join(root,"fulltemp");mkdirSync(full);mkdirSync(fullTemp)
  const allInjection=`
    const cp=require('node:child_process'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{syncBuiltinESMExports}=require('node:module');const [mod,root,temp]=process.argv.slice(1),heads=new Map();let fail=false,fetches=0;
    cp.execFileSync=(cmd,args,opts)=>{assert.equal(cmd,'git');if(args.includes('--show-toplevel'))return root;if(args.includes('fetch')){heads.set(opts.cwd,args.at(-1));fetches++;return ''}if(args.includes('checkout')){fs.writeFileSync(path.join(opts.cwd,'fixture.ts'),'export const value = 1\\n');return ''}if(args.includes('HEAD'))return heads.get(opts.cwd);if(args.includes('ls-files')){assert.equal(opts.env.GIT_DIR,undefined);assert.equal(opts.env.GIT_CONFIG_NOSYSTEM,'1');if(fail)throw new Error('scan error');return Buffer.from('fixture.ts\\0')}return ''};
    syncBuiltinESMExports();import(require('node:url').pathToFileURL(mod).href).then((b)=>{assert.equal(b.cmdBench(true),0);assert.equal(fetches,8);assert.equal(Object.keys(JSON.parse(fs.readFileSync(path.join(root,'bench-history.json'),'utf8'))).length,8);assert.deepEqual(fs.readdirSync(temp),[]);const prior=fs.readFileSync(path.join(root,'bench-history.json'),'utf8');fail=true;assert.throws(()=>b.cmdBench(true),/scan error/);assert.deepEqual(fs.readdirSync(temp),[]);assert.equal(fs.readFileSync(path.join(root,'bench-history.json'),'utf8'),prior)}).catch(e=>{console.error(e);process.exitCode=1});`
  const all=spawnSync(process.execPath,["-e",allInjection,mod,full,fullTemp],{cwd:full,env:{...env,TMPDIR:fullTemp,TMP:fullTemp,TEMP:fullTemp},encoding:"utf8",timeout:20000});assert.equal(all.status,0,all.stderr)
  if(process.platform!=="win32"){
    const repo=join(root,"remote"),bin=join(root,"bin");mkdirSync(repo);mkdirSync(bin)
    const gitEnv={...process.env,GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"/dev/null"};for(const k of ["GIT_DIR","GIT_WORK_TREE","GIT_INDEX_FILE","GIT_CONFIG_COUNT","GIT_CONFIG_PARAMETERS"])delete gitEnv[k]
    const git=(args)=>{const r=spawnSync("git",args,{cwd:repo,env:gitEnv,encoding:"utf8",timeout:10000});assert.equal(r.status,0,r.stderr);return r.stdout.trim()}
    git(["init","-q"]);git(["config","user.name","Test"]);git(["config","user.email","test@example.org"]);writeFileSync(join(repo,"a.ts"),"export const x = 1\n");git(["add","a.ts"]);git(["commit","-qm","fixture"]);const realSha=git(["rev-parse","HEAD"])
    const realGit=spawnSync("which",["git"],{encoding:"utf8"}).stdout.trim(), shim=join(bin,"git"), shimJs=join(bin,"shim.cjs")
    writeFileSync(shimJs,`const cp=require('node:child_process'),a=process.argv.slice(2);const i=a.indexOf('https://github.com/owner/repo');if(i!==-1){a[i]=${JSON.stringify(repo)};a.splice(a.indexOf('fetch'),0,'-c','protocol.file.allow=always')}const r=cp.spawnSync(${JSON.stringify(realGit)},a,{stdio:'inherit',env:process.env});process.exit(r.status===null?2:r.status);`)
    writeFileSync(shim,`#!/bin/sh\nexec "${process.execPath}" "${shimJs}" "$@"\n`);chmodSync(shim,0o755)
    const realTest=`import {benchEnsureRepo,benchScanRepo,disposeBenchRepo} from ${JSON.stringify(new URL(`file://${mod}`).href)};import {existsSync} from 'node:fs';const dir=benchEnsureRepo('owner/repo',${JSON.stringify(realSha)});if(!dir)process.exit(3);try{benchScanRepo(dir)}finally{disposeBenchRepo(dir)}if(existsSync(dir))process.exit(4);`
    const real=spawnSync(process.execPath,["--input-type=module","-e",realTest],{cwd:root,env:{...gitEnv,TMPDIR:temp,STOP_AI_SLOP_BENCH_CACHE:cache,GIT_DIR:"foreign",GIT_CONFIG_COUNT:"1",GIT_CONFIG_KEY_0:"core.fsmonitor",GIT_CONFIG_VALUE_0:"evil",PATH:bin+":"+process.env.PATH},encoding:"utf8",timeout:30000})
    assert.equal(real.status,0,real.stderr);assert.equal(readFileSync(join(cache,"owner--repo","valuable"),"utf8"),"preserve")
  }
  console.log("benchmark repos: private lifecycle, pinned checkout, foreign cache and cleanup checks passed")
} finally {rmSync(root,{recursive:true,force:true})}
