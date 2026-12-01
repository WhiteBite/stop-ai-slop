#!/usr/bin/env node
import {readFileSync,writeFileSync} from "node:fs"
import {fileURLToPath} from "node:url"
import {checkForbiddenCapabilities} from "../src/arch/advanced.mjs"
const target=fileURLToPath(new URL("../../../tests/oracle/v2-arch-capability.json",import.meta.url))
const lines=[
  'const env = process.env.SECRET', 'const x = Deno.env.get("X")', 'import { readFileSync } from "node:fs"',
  'const data = fs.readFileSync(file)', 'open("path", "w")', 'const x = fetch("/")', 'import axios from "axios"',
  'const sql = "SELECT a FROM users"', 'const sql = "update users set x = 1"', 'import pg from "pg"',
  'execSync("rm")', 'subprocess.run(["x"])', 'eval("x")', 'new Function("x")', 'doCustomThing()',
  '// process.env is mentioned here', '/* fetch("/")\nprocess.env.X\n*/',
  'const x = fetch("/") // stop-ai-slop-ignore-line', 'const x = fetch("/") // STOP-AI-SLOP-IGNORE-LINE',
  'nothing dangerous', '  ']
const records=[{rel:"src/domain/a.ts",text:lines.join("\r\n")},{rel:"src/domain/b.py",text:lines.join("\n")},{rel:"src/api/c.ts",text:lines.join("\n")},{rel:"notes/custom.unknown",text:"process.env.VALUE\nfetch()\n"}]
const specs=[]
for(const cap of ["process.env","fs","fetch","sql","child_process","eval","doCustomThing"," doCustomThing ","missing.cap",""]) specs.push({name:`single-${cap}`,rules:[{name:"domain",match:"src/domain/**",forbid:[cap]}]})
specs.push({name:"overlap",rules:[{name:"all",match:["src/**","notes/**"],forbid:["fetch","process.env","fs","sql"]},{name:"api",match:"src/api/?*.ts",forbid:["eval","fetch"]}]})
specs.push({name:"changed",rules:[{name:"all",match:"src/**",forbid:["fetch","sql"]}],changed:["src/api/c.ts"]})
specs.push({name:"no-rules",rules:[]})
const cases=specs.map(s=>({...s,records,expected:checkForbiddenCapabilities(records,s.rules,s.changed?new Set(s.changed):null)}))
const content=JSON.stringify(cases)+"\n"
if(process.argv[2]==="--write"){writeFileSync(target,content);console.log("gen-arch-capability-fixtures: wrote fixtures")}
else if(process.argv[2]==="--check"){if(readFileSync(target,"utf8")!==content){console.error("gen-arch-capability-fixtures: out of sync");process.exitCode=1}else console.log("gen-arch-capability-fixtures: in sync")}
else {console.error("usage: gen-arch-capability-fixtures.mjs --write | --check");process.exitCode=2}
