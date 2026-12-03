#!/usr/bin/env node
import assert from "node:assert/strict"
import { missingGeneratorChecks } from "../../skill/scripts/check-generator-ci.mjs"

const scripts = ["skill/scripts/gen-a.mjs", "skill/scripts/rust/gen-b.mjs"]
assert.deepEqual(missingGeneratorChecks(scripts, "  - run: node skill/scripts/gen-a.mjs --check\n  - run: node skill/scripts/rust/gen-b.mjs --check\n"), [])
assert.deepEqual(missingGeneratorChecks(scripts, "# - run: node skill/scripts/gen-a.mjs --check\n  - run: node skill/scripts/rust/gen-b.mjs --write\n"), scripts)
assert.deepEqual(missingGeneratorChecks(scripts, "  - run: node skill/scripts/gen-a.mjs --check-extra\n  - run: node skill/scripts/rust/gen-b.mjs --check\n"), [scripts[0]])
console.log("generator CI inventory: missing, commented and wrong-mode steps detected")
