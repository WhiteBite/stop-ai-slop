#!/usr/bin/env node
import {spawnSync} from "node:child_process"
import {mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {dirname,join,resolve} from "node:path"
import {fileURLToPath} from "node:url"
const candidate=resolve(process.argv[2]??"target/release/stop-ai-slop")
const nodeCli=fileURLToPath(new URL("../scan.mjs",import.meta.url))
const graphs=JSON.parse(readFileSync(new URL("../../../tests/oracle/v2-arch-analysis.json",import.meta.url),"utf8"))
const structures=JSON.parse(readFileSync(new URL("../../../tests/oracle/v2-arch-structure.json",import.meta.url),"utf8"))
let checks=0
function run(cmd,args,cwd){const r=spawnSync(cmd,args,{cwd,encoding:"utf8"});if(r.error)throw r.error;return {status:r.status,stdout:r.stdout,stderr:r.stderr}}
function compare(dir,args,name){const reference=run(process.execPath,[nodeCli,...args],dir),actual=run(candidate,args,dir);if(reference.status!==actual.status||reference.stdout!==actual.stdout)throw new Error(`${name}: ${JSON.stringify({args,reference,actual},null,2)}`);checks++}
function materialize(files,callback){const dir=mkdtempSync(join(tmpdir(),"slop-native-arch-"));try{for(const [name,content] of Object.entries(files)){const file=join(dir,name);mkdirSync(dirname(file),{recursive:true});writeFileSync(file,content)}callback(dir)}finally{rmSync(dir,{recursive:true,force:true})}}
const formats=["json","sarif","agent","text"]
for(const c of graphs.filter(c=>["cycles-layers-barrels","polyglot","empty","graph-0","graph-15","graph-42","graph-63"].includes(c.name))){
  const files={...c.files,"tsconfig.json":c.tsconfig,...(c.goModule?{"go.mod":`module ${c.goModule}\n`}:{})}
  materialize(files,dir=>{for(const format of formats)compare(dir,["--arch","--format",format],`${c.name}/${format}`)})
}
const layerCase=graphs.find(c=>c.name==="cycles-layers-barrels")
materialize({...layerCase.files,"tsconfig.json":layerCase.tsconfig},dir=>{
  const layers=JSON.stringify(layerCase.layers)
  writeFileSync(join(dir,"layers.json"),layers)
  for(const format of formats){
    compare(dir,["--arch","--layers",layers,"--format",format],`layers-inline/${format}`)
    compare(dir,["--arch","--layers","layers.json","--format",format],`layers-file/${format}`)
  }
})
materialize({...layerCase.files,"tsconfig.json":layerCase.tsconfig},dir=>{
  const config=[
    "archLayers:",
    "  - name: domain", "    match:", "      - src/domain/**", "    allow: []",
    "  - name: api", "    match: [src/api/**]", "    allow: [domain]",
    "  - name: other", "    match: src/*.ts", "    allow:", "      - api",
    "archForbiddenCapabilities:",
    "  - name: forbidden-domain", "    match: [src/domain/**]", "    forbid: [fetch, process.env]",
    "  - name: forbid-eval", "    match:", "      - src/api/**", "    forbid:", "      - eval", "      - sql",
    "archAllowCycles:", "  - src/domain/a.ts <-> src/api/b.ts <-> src/api/c.ts",
    "harnessRules:", "  arch/forbidden-capability: warning", ""
  ].join("\n")
  writeFileSync(join(dir,".stop-ai-slop.yaml"),config)
  writeFileSync(join(dir,"src/domain/a.ts"),layerCase.files["src/domain/a.ts"]+'const key = process.env.X\nfetch("/")\n')
  writeFileSync(join(dir,"src/api/c.ts"),layerCase.files["src/api/c.ts"]+'eval("code")\nconst sql = "SELECT x FROM t"\n')
  for(const format of formats){
    compare(dir,["--arch","--format",format],`arch-config/${format}`)
    compare(dir,["--arch","--layers","[]","--format",format],`arch-layer-override/${format}`)
  }
  for(const args of [["init","-q"],["config","user.email","test@example.org"],["config","user.name","Test"],["add","."],["commit","-qm","initial"]]){const r=run("git",args,dir);if(r.status!==0)throw new Error(`git failed: ${r.stderr}`)}
  writeFileSync(join(dir,"src/api/c.ts"),layerCase.files["src/api/c.ts"]+'eval("code")\n// changed\n')
  for(const format of formats) compare(dir,["--arch","--diff","HEAD","--format",format],`arch-config-diff/${format}`)
  if(run("git",["add","."],dir).status!==0)throw new Error("git add failed")
  for(const format of formats) compare(dir,["--arch","--staged","--format",format],`arch-config-staged/${format}`)
})
materialize({...layerCase.files,"tsconfig.json":layerCase.tsconfig},dir=>{
  for(const [name,cycle] of [
    ["comma","src/api/b.ts,src/api/c.ts,src/domain/a.ts"],
    ["arrows","src/domain/a.ts -> src/api/b.ts -> src/api/c.ts"],
    ["extra","src/api/b.ts <-> src/api/c.ts <-> src/domain/a.ts <-> src/unused.ts"],
    ["incomplete","src/api/b.ts <-> src/domain/a.ts"],
    ["one","src/domain/a.ts"]
  ]) {
    writeFileSync(join(dir,".stop-ai-slop.yaml"),`archAllowCycles: ${cycle}\n`)
    compare(dir,["--arch","--format","json"],`cycles-${name}`)
  }
  writeFileSync(join(dir,".stop-ai-slop.yaml"),"archLayers:\n  - name: domain\n    match: [src/domain/**, src/unused/**]\n    allow: []\n  - name: api\n    match: src/api/**\n    allow: [domain, domain]\narchForbiddenCapabilities:\n  - name: restrictions\n    match: [src/domain/**]\n    forbid: [process.env, fetch]\n")
  writeFileSync(join(dir,"src/domain/a.ts"),layerCase.files["src/domain/a.ts"]+'const e = process.env.X; fetch("/")\n')
  compare(dir,["--arch","--format","json"],"config-inline-and-duplicates")
})
const sample=structures.find(c=>c.name==="all-small-limits")
materialize(sample.files,dir=>{
  for(const format of formats){compare(dir,["--arch","--max-file-lines","1","--max-dir-entries","1","--format",format],`limits/${format}`);compare(dir,["--arch","--strict","--max-file-lines","1","--max-dir-entries","1","--format",format],`strict/${format}`)}
  compare(dir,["--arch","src/nested","--max-dir-entries","1","--format","json"],"scope")
  writeFileSync(join(dir,".stop-ai-slop.yaml"),"archMaxFileLines: 1\narchMaxDirEntries: 1\nharnessRules:\n  arch/long-file: off\n")
  compare(dir,["--arch","--format","json"],"config")
  for(const args of [["init","-q"],["config","user.email","test@example.org"],["config","user.name","Test"],["add","."],["commit","-qm","initial"]]){const r=run("git",args,dir);if(r.status!==0)throw new Error(`git failed: ${r.stderr}`)}
  writeFileSync(join(dir,"src/a.ts"),sample.files["src/a.ts"]+"// changed\n")
  for(const format of formats)compare(dir,["--arch","--diff","HEAD","--format",format],`diff/${format}`)
  if(run("git",["add","."],dir).status!==0)throw new Error("git add failed")
  for(const format of formats)compare(dir,["--arch","--staged","--format",format],`staged/${format}`)
})
materialize({"src/a.ts": "import {b} from \"./generated\"\nexport const a = 1\n", "src/generated.ts": "// Code generated by tool. DO NOT EDIT.\nimport {a} from \"./a\"\nexport const b = a\n"},dir=>{
  compare(dir,["--arch","--format","json"],"generated-skipped")
  writeFileSync(join(dir,".stop-ai-slop.yaml"),"scanGenerated: true\n")
  compare(dir,["--arch","--format","json"],"generated-enabled")
})
const deep=["export function deep(x) {", "  if (x) {", "    if (x.one) {", "      if (x.two) {", "        if (x.three) {", "          if (x.four) {", "            if (x.five) {", "              return x.value", "            }", "          }", "        }", "      }", "    }", "  }", "}", ""].join("\n")
materialize({"src/deep.ts":deep,"src/copy.ts":deep,"src/other.ts":"export const ok = 1\n"},dir=>{
  compare(dir,["--arch","--hotspots","--format","json"],"hotspots-no-history")
  for(const args of [["init","-q"],["config","user.email","test@example.org"],["config","user.name","Test"],["add","."],["commit","-qm","initial"]]){const r=run("git",args,dir);if(r.status!==0)throw new Error(`git failed: ${r.stderr}`)}
  for(let i=0;i<7;i++){
    writeFileSync(join(dir,"src/deep.ts"),deep+`// edit ${i}\n`)
    if(run("git",["add","."],dir).status!==0||run("git",["commit","-qm",`change ${i}`],dir).status!==0)throw new Error("git history failed")
  }
  for(const format of formats){
    compare(dir,["--arch","--hotspots","--format",format],`hotspots/${format}`)
    compare(dir,["--arch","--hotspots","--clone-min-lines","4","--arch-engine","native","--format",format],`hotspot-options/${format}`)
  }
  writeFileSync(join(dir,".stop-ai-slop.yaml"),"cloneMinLines: 4\nharnessRules:\n  arch/hotspot-rot: error\n")
  for(const format of formats) compare(dir,["--arch","--hotspots","--format",format],`hotspot-config/${format}`)
  writeFileSync(join(dir,"src/other.ts"),"export const ok = 2\n")
  for(const format of formats) compare(dir,["--arch","--hotspots","--diff","HEAD","--format",format],`hotspot-diff/${format}`)
  if(run("git",["add","."],dir).status!==0)throw new Error("git add failed")
  for(const format of formats) compare(dir,["--arch","--hotspots","--staged","--format",format],`hotspot-staged/${format}`)
})
materialize({"src/a.ts":"export const a = 1\n"},dir=>{
  for(const args of [["--arch","--arch-engine","auto"],["--arch","--layers","[broken"]]) {
    const actual=run(candidate,args,dir);if(actual.status!==2)throw new Error(`unsupported options must fail closed: ${JSON.stringify({args,actual})}`);checks++
  }
  writeFileSync(join(dir,"tsconfig.json"),"{not-json}")
  const invalidConfig=run(candidate,["--arch"],dir);if(invalidConfig.status!==2)throw new Error(`malformed tsconfig must fail closed: ${JSON.stringify(invalidConfig)}`);checks++
  rmSync(join(dir,"tsconfig.json"))
  writeFileSync(join(dir,".stop-ai-slop.yaml"),"proseRhythm: true\n")
  const actual=run(candidate,["--arch"],dir);if(actual.status!==2)throw new Error(`unsupported config must fail closed: ${JSON.stringify(actual)}`);checks++
})
console.log(`native arch CLI: ${checks} checks passed; external architecture engines remain unsupported`)
