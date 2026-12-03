#!/usr/bin/env node
import assert from "node:assert/strict"
import { mismatchedReferenceLinks } from "../../skill/scripts/check-reference-links.mjs"

const input = [
  "[`obra/superpowers`](https://github.com/obra/superpowers)",
  "[Owner/Repo](https://github.com/owner/repo/tree/main/README.md)",
  "[`owner/repo`](https://github.com/elsewhere/other)",
  "[owner/repo](https://github.com/topics/owner)",
  "[owner/repo](https://github.com.evil.test/owner/repo)",
  "[owner/repo](http://github.com/owner/repo)",
  "[owner/repo](https://user@github.com/owner/repo)",
  "[report](https://example.com)",
].join("\n")
const failures = mismatchedReferenceLinks(input)
assert.deepEqual(failures.map(({ line }) => line), [3, 4, 5, 6, 7])
assert.ok(failures.every(({ label }) => label === "owner/repo"))
assert.deepEqual(mismatchedReferenceLinks("[owner/repo](https://github.com/Owner/Repo#readme)"), [])
console.log("reference link check: matched labels, wrong target, host, protocol and credential cases passed")
