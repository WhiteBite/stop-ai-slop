#!/usr/bin/env node
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {join} from "node:path"
import {fileURLToPath} from "node:url"
import {barePackageName,collectDeclaredJsPackages,loadPythonDeps,loadCargoDeps,loadGoRequires,matchesTsAlias} from "../src/drift/checks.mjs"
const target=fileURLToPath(new URL("../../../tests/oracle/v2-drift-manifests.json",import.meta.url))
const root=mkdtempSync(join(tmpdir(),"slop-drift-manifests-"))
const python=[
  {}, {pyproject:""}, {requirements:""},
  {pyproject:'[project]\ndependencies=["Requests>=2", "my-pkg[http] ~= 1", "a.b; python_version < 4", "plain-name"]\n',requirements:'Flask>=1\nmy-pkg[extra]>=2 # comment\n--extra-index-url https://x\ngit+https://x\n'},
  {pyproject:'foo = "value"\nname = "hello-world"\n# "commented>=1"\n[tool.foo]\nthing="CAPS.PKG == 1"'},
  {requirements:'  # comment\nDjango~=5\nfoo-bar==1\nSome_Name\n-e ./path\n./local\n'},
]
const cargo=[
  null, '', '[package]\nname = "demo-pkg"\n[dependencies]\nserde = "1"\nserde-json.workspace = true\n[dev-dependencies]\nproptest = "1"\n',
  '[workspace.dependencies]\nfoo-bar = { package = "other" }\n[target.\'cfg(unix)\'.dependencies]\nlibc = "1"\n[build-dependencies]\ncc = "1"\n',
  '[package]\nname = "abc#def"\n[lib]\nname = "core_lib"\n[dependencies.foo]\nname = "nope"\n[target.x.dev-dependencies]\ndep.workspace = true\n',
  '[dependencies]\n"quoted-key" = "1"\nfoo.bar = "1"\nempty\n# comment\n',
]
const go=[null,'','module example.org/app\nrequire example.org/a v1.0.0\nrequire (\nexample.org/b v1.0.1 // comment\nexample.org/c v2.0.0\n)\n',
 'require(\n example.org/x v0.0.1\n) // note\nrequire example.org/y v1.2\n',
 'require (\na v1\n// comment\nmissing-version\n)tail\nrequire z v2\n',
 'module example.org/app\nreplace example.org/a => example.org/b v1\n']
const pkgs=[[],[{name:"demo",dependencies:{a:"1","@scope/pkg":"*"},devDependencies:{"dev-pkg":"^1"},engines:{vscode:"*"}}],
 [{name:"root",peerDependencies:{"peer-pkg":"*"},optionalDependencies:{optional:"1"}},{name:"inner",dependencies:["x","y"],engines:{vscode:12}}],
 [{dependencies:null,devDependencies:"not an object",optionalDependencies:{"é":"1","𝄞":"1"}}]]
const aliases=[{prefix:"@/",suffix:"",hasWildcard:true,targets:["src/*"]},{prefix:"foo",suffix:".js",hasWildcard:true,targets:[]},{prefix:"exact",suffix:"",hasWildcard:false,targets:["a"]}]
const aliasSpecs=["@/x","@/","foo.js","foo/bar.js","fooX.js","foo.x","exact","exact/x","external"]
const specs=['','abc','abc/sub','@foo/pkg','@foo/pkg/sub','@foo','@/pkg/deep','node:fs','/abs']
try {
  const py=python.map(c=>{for(const f of ['pyproject.toml','requirements.txt'])rmSync(join(root,f),{force:true});if(c.pyproject!==undefined)writeFileSync(join(root,'pyproject.toml'),c.pyproject);if(c.requirements!==undefined)writeFileSync(join(root,'requirements.txt'),c.requirements);const x=loadPythonDeps(root);return {...c,expected:{hasManifest:x.hasManifest,deps:[...x.deps].sort()}}})
  const rs=cargo.map(text=>{const p=join(root,'Cargo.toml');rmSync(p,{force:true});if(text!==null)writeFileSync(p,text);const x=loadCargoDeps(root);return {text,expected:{hasManifest:x.hasManifest,crates:[...x.crates].sort()}}})
  const goCases=go.map(text=>{const p=join(root,'go.mod');rmSync(p,{force:true});if(text!==null)writeFileSync(p,text);return {text,expected:loadGoRequires(root)}})
  const js=pkgs.map(packages=>({packages,expected:[...collectDeclaredJsPackages(packages.map(pkg=>({pkg})))].sort()}))
  const bare=specs.map(spec=>({spec,expected:barePackageName(spec)}))
  const alias=aliasSpecs.map(spec=>({spec,expected:matchesTsAlias(spec,{entries:aliases})}))
  const content=JSON.stringify({py,rs,go:goCases,js,bare,aliases,alias})+"\n"
  if(process.argv[2]==="--write"){writeFileSync(target,content);console.log("gen-drift-manifest-fixtures: wrote fixtures")}
  else if(process.argv[2]==="--check"){if(readFileSync(target,"utf8")!==content){console.error("gen-drift-manifest-fixtures: out of sync");process.exitCode=1}else console.log("gen-drift-manifest-fixtures: in sync")}
  else {console.error("usage: gen-drift-manifest-fixtures.mjs --write | --check");process.exitCode=2}
} finally {rmSync(root,{recursive:true,force:true})}
