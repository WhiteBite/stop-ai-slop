#!/usr/bin/env node
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { checkArch, countSloc } from "../src/arch/checks.mjs"
import { profileFor, PROFILES } from "../src/profiles.mjs"
import { runGenerator } from "../lib/run-generator.mjs"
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
  "src/fn.ts":"export function alpha() {\n  const a = 1\n  const b = 2\n  const c = a + b\n  return c\n}\nexport const ok = alpha()\n",
  "src/fn.py":"def beta():\n    x = 1\n    y = 2\n    z = x + y\n    return z\n",
  "src/control.ts":"export function outer() {\n  if (true) {\n    const a = 1\n    const b = 2\n    const c = a + b\n    return c\n  }\n  return 0\n}\n",
  "src/nestedfn.ts":"export function outerLong() {\n  function innerLong() {\n    const a = 1\n    const b = 2\n    const c = 3\n    const d = 4\n    return a + b + c + d\n  }\n  const x = 1\n  const y = 2\n  const z = 3\n  return innerLong() + x + y + z\n}\n",
  "src/template.ts":"export function wrap() {\n  const t = `a {\nb }\n`\n  return t\n}\nexport function tail() {\n  const x0 = 0\n  const x1 = 1\n  const x2 = 2\n  const x3 = 3\n  const x4 = 4\n  const x5 = 5\n  const x6 = 6\n  return x0\n}\n",
}
const specs=[
  {name:"all-small-limits",paths:["."],maxFileLines:1,maxDirEntries:1},
  {name:"root-large-limits",paths:["."],maxFileLines:1000,maxDirEntries:15},
  {name:"changed-only",paths:["."],maxFileLines:1,maxDirEntries:1,changed:["src/nested/c.py"]},
  {name:"changed-other-directory",paths:["."],maxFileLines:1,maxDirEntries:1,changed:["src/a.ts","test/e.js"]},
  {name:"scoped",paths:["src/nested"],maxFileLines:2,maxDirEntries:1},
  {name:"explicit-file",paths:["src/b.ts"],maxFileLines:1,maxDirEntries:0},
  {name:"zero",paths:["."],maxFileLines:0,maxDirEntries:0},
  {name:"long-functions",paths:["."],maxFileLines:1000,maxDirEntries:15,maxFunctionLines:3},
  {name:"long-functions-changed",paths:["."],maxFileLines:1000,maxDirEntries:15,maxFunctionLines:3,changed:["src/fn.ts"]},
]
const root=mkdtempSync(join(tmpdir(),"slop-arch-structure-"))
try {
  for(const [rel,text] of Object.entries(files)){const p=join(root,rel);mkdirSync(dirname(p),{recursive:true});writeFileSync(p,text)}
  const cases=specs.map(spec=>{
    const selected=Object.fromEntries(Object.entries(files).filter(([rel])=>spec.paths.some(p=>p==="."||rel===p||rel.startsWith(p+"/"))))
    const opts={maxFileLines:spec.maxFileLines,maxDirEntries:spec.maxDirEntries,maxFunctionLines:spec.maxFunctionLines??150,changedFiles:spec.changed?new Set(spec.changed):null}
    const expected=checkArch(spec.paths,root,opts).filter(f=>f.rule==="arch/long-file"||f.rule==="arch/wide-directory"||f.rule==="arch/long-function").map(({rel,rule,severity,lineNo,lines,reason,fixHint,picture})=>({rel,rule,severity,lineNo,lines,reason,fixHint,picture}))
    const sloc=Object.fromEntries(Object.entries(selected).map(([rel,text])=>[rel,countSloc(text.replaceAll("\r\n","\n").split("\n"),profileFor(rel)??PROFILES.legacy)]))
    return {...spec,files:selected,sloc,expected}
  })
  const content=JSON.stringify(cases)+"\n"
  runGenerator({ name: "gen-arch-structure-fixtures", target, content })
} finally {rmSync(root,{recursive:true,force:true})}
