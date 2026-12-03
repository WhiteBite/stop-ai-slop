#!/usr/bin/env node
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8")
const harness = read("docs/HARNESS_SUPPORT.md")
assert.match(harness, /reports whether the binary is executable in the doctor process environment/)
assert.match(harness, /does not execute the binary or verify protocol, trust, or a real harness/)
assert.doesNotMatch(harness, /not that the supplied native binary/)
const migration = read("docs/RUST_MIGRATION.md")
assert.match(migration, /static UI\s+`--before` \/ `--kept` snapshots are implemented/)
assert.match(migration, /browser\/CDP rendering is not/)
assert.doesNotMatch(migration, /UI snapshots and browser rendering are unsupported/)
const roadmap = read("docs/ROADMAP.md")
assert.match(roadmap, /не подпись: тот, кто может изменить receipt, может пересчитать SHA-256/)
assert.match(roadmap, /релиз v3 не подтверждён/)
console.log("documentation contracts: native doctor, snapshots, receipt trust and release status")
