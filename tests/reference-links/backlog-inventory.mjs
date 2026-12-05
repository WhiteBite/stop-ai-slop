#!/usr/bin/env node
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

function openIds(text) {
  return [...text.matchAll(/^- \[ \] \*\*([A-Z][A-Za-z0-9-]*):/gm)].map((match) => match[1])
}
function summaryIds(text) {
  return [...text.matchAll(/^\| \*\*([A-Z][A-Za-z0-9-]*)\*\* \|/gm)].map((match) => match[1])
}
function validate(backlog, summary) {
  const open = openIds(backlog), listed = summaryIds(summary)
  assert.equal(new Set(open).size, open.length, "duplicate open IDs")
  assert.equal(new Set(listed).size, listed.length, "duplicate summary IDs")
  assert.ok(open.length > 0, "no open items found")
  assert.deepEqual([...listed].sort(), [...open].sort(), "summary must list exactly every unchecked top-level backlog item")
}
validate("- [ ] **A-01: a**\n- [ ] **REG-02b: lower**\n- [x] **A-02: b**\n", "| **A-01** | details |\n| **REG-02b** | lower |\n")
assert.throws(() => validate("- [ ] **A-01: a**\n- [ ] **A-02: b**\n", "| **A-01** | details |\n"))
assert.throws(() => validate("- [ ] **A-01: a**\n", "| **A-01** | details |\n| **A-02** | stale |\n"))
assert.throws(() => validate("- [ ] **A-01: a**\n", "| **A-01** | one |\n| **A-01** | duplicate |\n"))
const backlog = readFileSync(new URL("../../docs/BACKLOG.md", import.meta.url), "utf8")
const summary = readFileSync(new URL("../../docs/REMAINING_WORK.md", import.meta.url), "utf8")
validate(backlog, summary)
console.log(`remaining work inventory: ${openIds(backlog).length} open IDs, no omissions or stale entries`)
