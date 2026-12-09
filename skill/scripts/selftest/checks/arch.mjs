import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { checkArch } from "../../src/arch/checks.mjs"
import { coversCycleKey } from "../../src/arch/graph.mjs"
import { buildImportContext, resolveLocalImport } from "../../src/arch/imports.mjs"

function writeTree(base, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(base, rel)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
}

export default async function ({ check, runCli, dir }) {
  const cycDir = join(dir, "arch-cycle-js")
  writeTree(cycDir, {
    "tsconfig.json": '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["src/*"] } } }\n',
    "src/a.ts": 'import { b1, b2 } from "@/b"\nexport const a = () => b1() + b2()\n',
    "src/b.ts": 'import { c } from "./barrel"\nexport const b1 = () => c()\nexport const b2 = () => 1\n',
    "src/barrel/index.ts": 'export { c } from "../c"\n',
    "src/c.ts": 'import { a } from "./a"\nexport const c = () => a()\n',
  })
  const cycFindings = checkArch(["."], cycDir, {})
  const cyc = cycFindings.find((f) => f.rule === "arch/module-cycle")
  check(
    "arch-cycle-js-barrel-paths: tsconfig paths + barrel unwrapping ловят 3-модульный цикл с picture",
    cyc !== undefined && cyc.picture.includes("━━━▶") && cyc.members.length === 3 && cyc.related.length === 3,
    JSON.stringify(cycFindings.map((f) => ({ rule: f.rule, reason: f.reason }))),
  )

  const scopedClean = checkArch(["."], cycDir, { changedFiles: new Set(["src/unrelated.ts"]) })
  const scopedHit = checkArch(["."], cycDir, { changedFiles: new Set(["src/c.ts"]) })
  check(
    "arch-diff-scope: changedFiles фильтрует циклы только по затронутым модулям",
    scopedClean.filter((f) => f.rule === "arch/module-cycle").length === 0 &&
      scopedHit.filter((f) => f.rule === "arch/module-cycle").length === 1,
    `clean=${scopedClean.length} hit=${scopedHit.length}`,
  )
  rmSync(cycDir, { recursive: true, force: true })

  const typeOnlyDir = join(dir, "arch-type-only")
  writeTree(typeOnlyDir, {
    "a.ts": 'import type { B } from "./b"\nexport type A = { b?: B }\nexport const x = 1\n',
    "b.ts": 'import { x } from "./a"\nexport type B = { n: number }\nexport const y = x\n',
    "c.ts": 'import { type D } from "./d"\nexport const cx = 1\n',
    "d.ts": 'import { cx } from "./c"\nexport type D = { s: string }\nexport const dx = cx\n',
    "e.ts": 'export type { F } from "./f"\nexport const ex = 1\n',
    "f.ts": 'import { ex } from "./e"\nexport type F = { z: number }\nexport const fx = ex\n',
    "p1.py": "from typing import TYPE_CHECKING\nif TYPE_CHECKING:\n    from p2 import Y\nX = 1\n",
    "p2.py": "from p1 import X\nY = X + 1\n",
  })
  const typeOnlyFindings = checkArch(["."], typeOnlyDir, {})
  check(
    "arch-type-only-exempt: TS import type, inline type specifier, export type re-export и Python TYPE_CHECKING не создают ложных циклов",
    typeOnlyFindings.filter((f) => f.rule === "arch/module-cycle").length === 0,
    JSON.stringify(typeOnlyFindings),
  )
  rmSync(typeOnlyDir, { recursive: true, force: true })

  const mixedDir = join(dir, "arch-mixed-type-value")
  writeTree(mixedDir, {
    "m.ts": 'import { type NType, nv } from "./n"\nexport const mv = nv\n',
    "n.ts": 'import { mv } from "./m"\nexport type NType = { q: number }\nexport const nv = mv\n',
  })
  const mixedFindings = checkArch(["."], mixedDir, {})
  check(
    "arch-mixed-type-value-cycle: value-спецификатор в mixed import сохраняет ребро и цикл ловится",
    mixedFindings.filter((f) => f.rule === "arch/module-cycle").length === 1,
    JSON.stringify(mixedFindings.map((f) => f.reason)),
  )
  rmSync(mixedDir, { recursive: true, force: true })

  const monoDir = join(dir, "arch-nested-tsconfig")
  writeTree(monoDir, {
    "tsconfig.json": '{ "compilerOptions": { "baseUrl": ".", "paths": { "@root/*": ["src/*"] } } }\n',
    "src/util.ts": "export const util = 1\n",
    "packages/app/tsconfig.json": '{ "compilerOptions": { "baseUrl": ".", "paths": { "@app/*": ["src/*"] } } }\n',
    "packages/app/src/one.ts": 'import { two } from "@app/two"\nexport const one = two\n',
    "packages/app/src/two.ts": 'import { one } from "@app/one"\nexport const two = one\n',
  })
  const monoFindings = checkArch(["."], monoDir, {})
  const monoCycles = monoFindings.filter((f) => f.rule === "arch/module-cycle")
  check(
    "arch-nested-tsconfig: path aliases резолвятся по ближайшему tsconfig в монорепе, цикл внутри пакета ловится",
    monoCycles.length === 1 && monoCycles[0].members.every((m) => m.startsWith("packages/app/")),
    JSON.stringify(monoFindings.map((f) => ({ rule: f.rule, reason: f.reason }))),
  )
  rmSync(monoDir, { recursive: true, force: true })

  const monoShadowDir = join(dir, "arch-nested-shadow")
  writeTree(monoShadowDir, {
    "tsconfig.json": '{ "compilerOptions": { "baseUrl": ".", "paths": { "@root/*": ["src/*"] } } }\n',
    "src/util.ts": "export const util = 1\n",
    "packages/pkg/tsconfig.json": '{ "compilerOptions": { "baseUrl": "." } }\n',
    "packages/pkg/src/a.ts": 'import { util } from "@root/util"\nexport const a = util\n',
  })
  const shadowCtx = buildImportContext(monoShadowDir, ["src/util.ts", "packages/pkg/src/a.ts"])
  const shadowed = resolveLocalImport("packages/pkg/src/a.ts", "js", "@root/util", shadowCtx)
  const rootVisible = resolveLocalImport("src/util.ts", "js", "@root/util", shadowCtx)
  check(
    "arch-nested-shadow: пустой nested tsconfig затеняет root aliases, root-файлы продолжают резолвиться",
    shadowed === null && rootVisible === "src/util.ts",
    `shadowed=${shadowed} rootVisible=${rootVisible}`,
  )
  rmSync(monoShadowDir, { recursive: true, force: true })

  const polyDir = join(dir, "arch-polyglot")
  writeTree(polyDir, {
    "go.mod": "module example.com/demo\n",
    "a/a.go": 'package a\nimport "example.com/demo/b"\nvar A = b.B\n',
    "b/b.go": 'package b\nimport "example.com/demo/a"\nvar B = a.A\n',
    "pkg/x.py": "from .y import y\nx = y\n",
    "pkg/y.py": "from .x import x\ny = x\n",
    "src/m1.rs": "use crate::m2::f2;\npub fn f1() { f2(); }\n",
    "src/m2.rs": "use crate::m1::f1;\npub fn f2() { f1(); }\n",
  })
  const polyCycles = checkArch(["."], polyDir, {}).filter((f) => f.rule === "arch/module-cycle")
  check(
    "arch-polyglot-cycles: циклы ловятся в Go, Python и Rust",
    polyCycles.length === 3,
    polyCycles.map((c) => c.reason).join(" | "),
  )
  rmSync(polyDir, { recursive: true, force: true })

  const layerDir = join(dir, "arch-layers")
  writeTree(layerDir, {
    "src/domain/order.ts": 'import { sql } from "../infra/db"\nexport const o = sql\n',
    "src/infra/db.ts": "export const sql = 1\n",
  })
  const layers = JSON.stringify([
    { name: "domain", match: "src/domain/**", allow: [] },
    { name: "infra", match: "src/infra/**", allow: ["domain"] },
  ])
  const layerCli = runCli(["--arch", ".", "--layers", layers, "--format=agent"], layerDir)
  check(
    "arch-layer-boundary-cli: запрещённый импорт domain -> infra блокируется [exit 1]",
    layerCli.status === 1 && layerCli.out.includes("arch/layer-boundary"),
    `exit ${layerCli.status}: ${layerCli.out.slice(0, 300)}`,
  )
  rmSync(layerDir, { recursive: true, force: true })

  const sizeDir = join(dir, "arch-size")
  const slocCode = Array.from({ length: 25 }, (_, i) => `export const v${i} = ${i}`).join("\n") + "\n"
  const commentsOnly = Array.from({ length: 50 }, (_, i) => `// comment ${i}`).join("\n") + "\nexport const ok = 1\n"
  const wideFiles = { "big.ts": slocCode, "comments.ts": commentsOnly }
  for (let i = 0; i < 6; i++) wideFiles[`wide/f${i}.ts`] = `export const w${i} = ${i}\n`
  writeTree(sizeDir, wideFiles)
  const sizeRes = checkArch(["."], sizeDir, { maxFileLines: 20, maxDirEntries: 4 })
  check(
    "arch-long-file-and-wide-dir: SLOC ловит big.ts, не ловит comments.ts, ловит wide/",
    sizeRes.some((f) => f.rule === "arch/long-file" && f.rel === "big.ts" && f.picture.includes("│")) &&
      !sizeRes.some((f) => f.rule === "arch/long-file" && f.rel === "comments.ts") &&
      sizeRes.some((f) => f.rule === "arch/wide-directory" && f.rel === "wide"),
    JSON.stringify(sizeRes.map((f) => ({ rule: f.rule, rel: f.rel, reason: f.reason }))),
  )
  rmSync(sizeDir, { recursive: true, force: true })

  check(
    "arch-monotone-cycle-allow: subset покрыт, расширенный цикл не покрыт",
    coversCycleKey(["a.ts", "b.ts", "c.ts"], ["a.ts", "b.ts"]) && !coversCycleKey(["a.ts", "b.ts"], ["a.ts", "b.ts", "c.ts"]),
    "coversCycleKey contract",
  )
}
