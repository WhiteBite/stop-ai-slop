#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { extractRawImports } from "../src/arch/imports.mjs"
const target = fileURLToPath(new URL("../../../tests/oracle/v2-arch-imports.json", import.meta.url))
const snippets = [
  'import foo from "./foo"', 'import { foo, bar as baz, type Bee } from "./module"',
  'import type { Foo } from "./types"', 'import { type Foo, type Bar } from "./types"',
  'import "side-effect"', 'export * from "./module"', 'export { a as b, c } from "./module"',
  'export const x = { from: "x" };', 'const x = import("./dynamic")', 'const x = require("./module")',
  'thing.require("./not")', 'thing.import("./not")', 'const x = "import foo from \\"fake\\""',
  '// import x from "./hidden"\nimport x from "./real"', '/* import x from "./hidden"\n */\nimport y from "./real"',
  'const re = /require\\("fake"\\)/; import x from "./real"',
  'import {\n Foo,\n Bar as B\n} from "./multi"', 'const template = `import "fake"`;\nimport "./real"',
  'import {name} from "has space"', 'import {a} from "./a"; import {b} from "./b"',
  'if TYPE_CHECKING:\n    from a import Foo\nfrom .real import A, B as C',
  'import typing, os as operating\nfrom x.y import (A, B)\n', 'if typing.TYPE_CHECKING:\n  import nope\nimport yes',
  'import "fmt"\nimport alias "x/y"', 'import (\n  "fmt"\n  foo "example.org/foo"\n)\n',
  'pub mod foo;\nuse crate::foo::Bar;\nuse std::path::Path;\nextern crate serde;',
  '/* use fake::Bar;\n */\nuse super::module::Thing;\npub(crate) mod child;',
  'import("é")\nimport café from "./café"', 'not an import', '',
]
const paths = ["src/a.ts", "src/a.mjs", "src/a.py", "src/a.go", "src/a.rs", "doc.md", ".ts", "..ts"]
const cases = []
for (const rel of paths) for (const snippet of snippets) for (const prefix of ["", "\n\n", "const x = 1\n"]) {
  const text = prefix + snippet
  cases.push({ rel, text, expected: extractRawImports(rel, text) })
}
const content = JSON.stringify(cases) + "\n"
if (process.argv[2] === "--write") { writeFileSync(target, content); console.log("gen-arch-import-fixtures: wrote fixtures") }
else if (process.argv[2] === "--check") {
  if (readFileSync(target, "utf8") !== content) { console.error("gen-arch-import-fixtures: out of sync"); process.exitCode = 1 }
  else console.log("gen-arch-import-fixtures: in sync")
} else { console.error("usage: gen-arch-import-fixtures.mjs --write | --check"); process.exitCode = 2 }
