#!/usr/bin/env node
import {mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {dirname,join,relative} from "node:path"
import {fileURLToPath} from "node:url"
import {findNearestPackageJson,collectDeclaredJsPackages,nearestCargoDeps} from "../src/drift/checks.mjs"
const target=fileURLToPath(new URL("../../../tests/oracle/v2-drift-nearest.json",import.meta.url))
const root=mkdtempSync(join(tmpdir(),"slop-drift-nearest-"))
const files={
  "package.json":'{"name":"root","dependencies":{"foo":"1"}}',
  "apps/package.json":'{"name":"apps","peerDependencies":{"bar":"1"}}',
  "apps/a/package.json":'{"name":"a","devDependencies":{"baz":"1"}}',
  "apps/b/package.json":'{bad json',
  "apps/c/package.json":'false',
  "Cargo.toml":'[package]\nname = "root-app"\n[dependencies]\nserde = "1"\n',
  "apps/a/Cargo.toml":'[package]\nname = "inner-app"\n[dependencies]\ninner-dep = "1"\n',
  "apps/b/Cargo.toml":'not toml',
}
const paths=["src/app.ts","apps/a/src/app.ts","apps/b/file.rs","apps/c/thing.rs","apps/a/main.rs","main.rs"]
try {
  for(const [rel,content] of Object.entries(files)){const p=join(root,rel);mkdirSync(dirname(p),{recursive:true});writeFileSync(p,content)}
  const cases=paths.map(rel=>{const pkgs=findNearestPackageJson(root,rel);const cargo=nearestCargoDeps(root,rel);return {rel,packageDirs:pkgs.map(p=>relative(root,p.dir).replaceAll('\\','/')||'.'),names:[...collectDeclaredJsPackages(pkgs)].sort(),cargo:{hasManifest:cargo.hasManifest,crates:[...cargo.crates].sort()}}})
  const content=JSON.stringify({files,cases})+"\n"
  if(process.argv[2]==="--write"){writeFileSync(target,content);console.log("gen-drift-nearest-fixtures: wrote fixtures")}
  else if(process.argv[2]==="--check"){if(readFileSync(target,"utf8")!==content){console.error("gen-drift-nearest-fixtures: out of sync");process.exitCode=1}else console.log("gen-drift-nearest-fixtures: in sync")}
  else {console.error("usage: gen-drift-nearest-fixtures.mjs --write | --check");process.exitCode=2}
} finally {rmSync(root,{recursive:true,force:true})}
