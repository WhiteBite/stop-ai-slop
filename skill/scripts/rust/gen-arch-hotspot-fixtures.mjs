#!/usr/bin/env node
import {readFileSync,writeFileSync} from "node:fs"
import {fileURLToPath} from "node:url"
import {checkHotspotRot,measureNestingDepth} from "../src/arch/advanced.mjs"
import {countSloc} from "../src/arch/checks.mjs"
import {profileFor} from "../src/profiles.mjs"
const target=fileURLToPath(new URL("../../../tests/oracle/v2-arch-hotspot.json",import.meta.url))
const records=[
  {rel:"src/deep.ts",text:'export function f() {\n if (x) {\n  for (x of y) {\n   while (x) {\n    if (y) {\n     if (z) { doIt() }\n    }\n   }\n  }\n }\n}\n'},
  {rel:"src/indented.py",text:'def f():\n    if x:\n        if y:\n            if z:\n                if a:\n                    if b:\n                        return 1\n'},
  {rel:"src/long.ts",text:'let x = 1\r\n'.repeat(20)},
  {rel:"src/comments.ts",text:'/* {\n{{{\n*/\n// {{\nconst text = "{{"\n'},
  {rel:"src/unicode.ts",text:'\u00a0\u00a0\u00a0\u00a0const value = 1\n\t\t\t\tlet x = 2\n'},
  {rel:"docs/skip.unknown",text:'const x = {{{{{{\n'},
  {rel:"src/low.ts",text:'{{{{{{\n'},
]
const churn={"src/deep.ts":8,"src/indented.py":12,"src/long.ts":9,"src/comments.ts":9,"src/unicode.ts":9,"docs/skip.unknown":30,"src/low.ts":7}
const cases=[]
for(const density of [null,0,0.05,1.25,2.55,12.25,99.95,100,1.005,7.35,50.45,33.333333333333336]){
 for(const setting of [{minChurn:8,minSloc:10,minDepth:6},{minChurn:0,minSloc:1,minDepth:1},{minChurn:9,minSloc:100,minDepth:4}]){
  const opts={...setting,churnMap:new Map(Object.entries(churn)),cloneDensityPct:density,countSloc}
  cases.push({density,...setting,records,churn,depths:records.map(r=>measureNestingDepth(r.text,profileFor(r.rel))),expected:checkHotspotRot(records,".",opts)})
 }
}
const content=JSON.stringify(cases)+"\n"
if(process.argv[2]==="--write"){writeFileSync(target,content);console.log("gen-arch-hotspot-fixtures: wrote fixtures")}
else if(process.argv[2]==="--check"){if(readFileSync(target,"utf8")!==content){console.error("gen-arch-hotspot-fixtures: out of sync");process.exitCode=1}else console.log("gen-arch-hotspot-fixtures: in sync")}
else {console.error("usage: gen-arch-hotspot-fixtures.mjs --write | --check");process.exitCode=2}
