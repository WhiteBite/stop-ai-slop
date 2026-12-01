#!/usr/bin/env node
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { checkArch, countSloc } from "../src/arch/checks.mjs"
import { profileFor, PROFILES } from "../src/profiles.mjs"
const target=fileURLToPath(new URL("../../../tests/oracle/v2-arch-structure.json",import.meta.url))
const files={
  "src/a.ts":"// comment\nconst a = 1\n/* block\nblock */\nconst b = 2\n\n",
  "src/b.ts":"let b = 1\nlet b2 = 2\nlet b3 = 3\n",
  "src/nested/c.py":"# comment\nx = 1\n\"\"\"doc\nmore\n\"\"\"\ny = 2\n",
  "src/nested/d.rs":"fn a() {}\nfn b() {}\n",
  "src/nested/very-long-filename-with-many-characters.ts":"let x = 1\n".repeat(65),
  "src/nested/long-é-🙂-filename.ts":"let y = 1\n".repeat(9),
  "test/e.js":"// only comments\n",
  "root.go":"package main\nfunc main() {}\n",
}
const specs=[
  {name:"all-small-limits",paths:["."],maxFileLines:1,maxDirEntries:1},
  {name:"root-large-limits",paths:["."],maxFileLines:1000,maxDirEntries:15},
  {name:"changed-only",paths:["."],maxFileLines:1,maxDirEntries:1,changed:["src/nested/c.py"]},
  {name:"changed-other-directory",paths:["."],maxFileLines:1,maxDirEntries:1,changed:["src/a.ts","test/e.js"]},
  {name:"scoped",paths:["src/nested"],maxFileLines:2,maxDirEntries:1},
  {name:"explicit-file",paths:["src/b.ts"],maxFileLines:1,maxDirEntries:0},
  {name:"zero",paths:["."],maxFileLines:0,maxDirEntries:0},
]
const root=mkdtempSync(join(tmpdir(),"slop-arch-structure-"))
try {
  for(const [rel,text] of Object.entries(files)){const p=join(root,rel);mkdirSync(dirname(p),{recursive:true});writeFileSync(p,text)}
  const cases=specs.map(spec=>{
    const selected=Object.fromEntries(Object.entries(files).filter(([rel])=>spec.paths.some(p=>p==="."||rel===p||rel.startsWith(p+"/"))))
    const opts={maxFileLines:spec.maxFileLines,maxDirEntries:spec.maxDirEntries,changedFiles:spec.changed?new Set(spec.changed):null}
    const expected=checkArch(spec.paths,root,opts).filter(f=>f.rule==="arch/long-file"||f.rule==="arch/wide-directory").map(({rel,rule,severity,lineNo,lines,reason,fixHint,picture})=>({rel,rule,severity,lineNo,lines,reason,fixHint,picture}))
    const sloc=Object.fromEntries(Object.entries(selected).map(([rel,text])=>[rel,countSloc(text.replaceAll("\r\n","\n").split("\n"),profileFor(rel)??PROFILES.legacy)]))
    return {...spec,files:selected,sloc,expected}
  })
  const content=JSON.stringify(cases)+"\n"
  if(process.argv[2]==="--write"){writeFileSync(target,content);console.log("gen-arch-structure-fixtures: wrote fixtures")}
  else if(process.argv[2]==="--check"){if(readFileSync(target,"utf8")!==content){console.error("gen-arch-structure-fixtures: out of sync");process.exitCode=1}else console.log("gen-arch-structure-fixtures: in sync")}
  else {console.error("usage: gen-arch-structure-fixtures.mjs --write | --check");process.exitCode=2}
} finally {rmSync(root,{recursive:true,force:true})}
