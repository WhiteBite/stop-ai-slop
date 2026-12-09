#!/usr/bin/env node
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { checkArch } from "../src/arch/checks.mjs"
import { runGenerator } from "../lib/run-generator.mjs"
const target = fileURLToPath(new URL("../../../tests/oracle/v2-arch-analysis.json", import.meta.url))
const roots = []
const js = {
  "src/domain/a.ts": 'import {One, Two} from "../api/b"\nimport {Other} from "../api/b"\nimport("../api/c")\n',
  "src/api/b.ts": 'import {A} from "../domain/a"\nimport {C} from "./c"\n',
  "src/api/c.ts": 'import {B} from "./b"\n',
  "src/consumer.ts": 'import {A} from "@/domain"\n',
  "src/domain/index.ts": 'export * from "./a"\nexport * from "./missing"\n',
  "src/isolated.ts": 'import("./consumer")\n',
}
const poly = {
  "src/one.py": "from .two import Two\n", "src/two.py": "from .one import One\n",
  "src/lib.rs": "mod a;\n", "src/a.rs": "use crate::b::B;\n", "src/b.rs": "use crate::a::A;\n",
  "a/a.go": 'package a\nimport "example.org/app/b"\n', "b/b.go": 'package b\nimport "example.org/app/a"\n',
}
const layers = [{name:"domain",match:["src/domain/**"],allow:[]},{name:"api",match:"src/api/**",allow:["domain"]},{name:"other",match:"src/*.ts",allow:[]}]
const specs = [
  {name:"cycles-layers-barrels", files:js, layers},
  {name:"changed-source", files:js, layers, changed:["src/consumer.ts"]},
  {name:"changed-cycle-member", files:js, layers, changed:["src/api/c.ts"]},
  {name:"allow-component", files:js, layers, allowCycles:[["src/api/b.ts","src/api/c.ts","src/domain/a.ts"]]},
  {name:"polyglot", files:poly, goModule:"example.org/app"},
  {name:"polyglot-filter", files:poly, goModule:"example.org/app", changed:["src/a.rs"]},
  {name:"duplicate-allowed-layers",files:js,layers:[{name:"domain",match:"src/domain/**",allow:["other","other","third"]},{name:"api",match:"src/api/**",allow:[]}]},
  {name:"empty",files:{"src/a.ts":"export const a = 1\n"}},
  {name:"type-only-no-cycle",files:{
    "src/ta.ts":'import type {TB} from "./tb"\nexport type TA={b?:TB}\nexport const ta=1\n',
    "src/tb.ts":'import {ta} from "./ta"\nexport type TB={n:number}\nexport const tb=ta\n',
    "src/tc.ts":'import {type TD} from "./td"\nexport const tc=1\n',
    "src/td.ts":'import {tc} from "./tc"\nexport type TD={s:string}\nexport const td=tc\n',
    "src/te.ts":'export type {TF} from "./tf"\nexport const te=1\n',
    "src/tf.ts":'import {te} from "./te"\nexport type TF={z:number}\nexport const tf=te\n',
  }},
  {name:"mixed-type-value-cycle",files:{
    "src/ma.ts":'import {type MBType,mbv} from "./mb"\nexport const mav=mbv\n',
    "src/mb.ts":'import {mav} from "./ma"\nexport type MBType={q:number}\nexport const mbv=mav\n',
  }},
  {name:"type-default-binding-cycle",files:{
    "src/da.ts":'import type from "./db"\nexport const dav=1\n',
    "src/db.ts":'import {dav} from "./da"\nexport default dav\n',
  }},
]
for (let bits=0; bits<64; bits++) {
  const names=["a","b","c"]
  const files=Object.fromEntries(names.map((name)=>[`${name}.ts`,"export const own = 1\n"]))
  let edge=0
  for (const from of names) for (const to of names) if (from!==to) {
    if (bits & (1<<edge)) files[`${from}.ts`] += edge%2 ? `import {X, Y} from "./${to}"\n` : `import {X} from "./${to}"\n`
    edge++
  }
  specs.push({name:`graph-${bits}`,files})
}
const tsconfig = '{"compilerOptions":{"baseUrl":".","paths":{"@/*":["src/*"]}}}'
try {
  const cases=specs.map((spec)=>{
    const root=mkdtempSync(join(tmpdir(),"slop-arch-analysis-")); roots.push(root)
    for (const [rel,text] of Object.entries(spec.files)) {const p=join(root,rel); mkdirSync(dirname(p),{recursive:true}); writeFileSync(p,text)}
    writeFileSync(join(root,"tsconfig.json"),tsconfig)
    if (spec.goModule) writeFileSync(join(root,"go.mod"),`module ${spec.goModule}\n`)
    const opts={maxFileLines:999999,maxDirEntries:999999,layers:spec.layers,allowCycles:spec.allowCycles,changedFiles:spec.changed ? new Set(spec.changed) : null}
    const expected=checkArch(["."],root,opts).filter(f=>f.rule==="arch/module-cycle"||f.rule==="arch/layer-boundary").map(({rel,rule,severity,lineNo,lines,reason,fixHint,picture,related})=>({rel,rule,severity,lineNo,lines,reason,fixHint,...picture===undefined?{}:{picture},...related===undefined?{}:{related}}))
    return {...spec,tsconfig,expected}
  })
  const content=JSON.stringify(cases)+"\n"
  runGenerator({ name: "gen-arch-analysis-fixtures", target, content })
} finally { for (const root of roots) rmSync(root,{recursive:true,force:true}) }
