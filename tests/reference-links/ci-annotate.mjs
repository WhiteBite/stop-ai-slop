#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { resolve } from "node:path"
const script = resolve("skill/scripts/ci-annotate.mjs")
const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8", timeout: 10000 })
let result = run(process.execPath, "-e", 'console.log("ok")')
assert.equal(result.status, 0); assert.equal(result.stdout, "ok\n"); assert.equal(result.stderr, "")
result = run(process.execPath, "-e", 'console.error("FAIL 100%\\r\\nmore"); process.exit(7)')
assert.equal(result.status, 7); assert.match(result.stderr, /FAIL 100%/)
assert.match(result.stderr, /::error::.*FAIL 100%25%0A/)
result = run(process.execPath, "-e", 'console.error("error: first\\n --> src/example.rs:12:3\\n detail\\nerror: second\\n --> src/other.rs:33:2"); process.exit(1)')
assert.match(result.stderr, /::error::.*first%0A --> src\/example\.rs:12:3%0A detail%0Aerror: second%0A --> src\/other\.rs:33:2/)
result = run(process.execPath, "-e", 'console.log("test result: ok. 1 passed; 0 failed;\\n".repeat(100)); console.log("test example ... FAILED\\nreason"); process.exit(1)')
assert.match(result.stderr, /::error::.*test example \.\.\. FAILED%0Areason/)
assert.doesNotMatch(result.stderr.split("::error::").at(-1).split("Last output:")[0], /test result: ok/)
result = run(process.execPath, "-e", 'console.error("x".repeat(40000)); process.exit(1)')
assert.equal(result.status, 1); assert(result.stderr.length < 60000)
result = run("not-a-real-ci-command-239847")
assert.equal(result.status, 2); assert.match(result.stderr, /ENOENT/)
console.log("CI annotation wrapper: success, failure, escaping, bounded context and missing executable")
