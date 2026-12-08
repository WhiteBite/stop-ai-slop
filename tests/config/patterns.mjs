#!/usr/bin/env node
import assert from "node:assert/strict"
import { performance } from "node:perf_hooks"
import { compileGlob } from "../../skill/scripts/src/runtime/paths.mjs"
import { assertSafeRegexSource, pathMatches, parseConfigText } from "../../skill/scripts/src/runtime/config.mjs"
import { detectCommentSlop } from "../../skill/scripts/src/detect.mjs"
import { PROFILES } from "../../skill/scripts/src/profiles.mjs"

// Legacy regex builders, kept verbatim to prove the NFA matcher preserves semantics.
function legacyPathBody(p) {
  return p
    .split(/(\*\*)/)
    .map((seg) => (seg === "**" ? ".*" : seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\*/g, "[^/]*")))
    .join("")
}
function legacyArchRe(glob) {
  const escaped = String(glob)
    .replaceAll("\\", "/")
    .replace(/[.+^${}()|[\]]/g, "\\$&")
    .replace(/\*\*/g, "\u0000")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]")
    .replace(/\u0000/g, ".*")
  return new RegExp(`^${escaped}$`)
}
const normalizePattern = (p) => p.replace(/^\.\//, "").replace(/\/+$/, "")

const PATH_PATTERNS = ["*.ts", "src/**", "**/gen/*.ts", "a/**/b/**/c", "foo*bar", "a?b", "a\\b", "**", "*", "a**b***c", "x/**/y/*.test.ts", "no-star", "a/b/c", "**/x"]
const ARCH_PATTERNS = ["src/**/*.ts", "**/*.test.ts", "app/?/index.ts", "a\\b\\*.ts", "deep/**/leaf", "*", "**", "x**y*z"]
const RELS = ["a.ts", "src/a/b", "src/x/y.ts", "a/x/b/y/c", "gen/x.ts", "fooXbar", "a/b", "x.ts", "no-star", "a/b/c/d", "deep/a/b/c/file.ts", "a?b", "test1.ts", "src/app/m/index.ts", "a/b/c.ts"]

let checked = 0
for (const raw of PATH_PATTERNS) {
  const p = normalizePattern(raw)
  const compiled = compileGlob(p, { questionMark: false, backslashIsSlash: false })
  const legacy = p.includes("*") ? new RegExp(`^${legacyPathBody(p)}$`) : null
  for (const rawRel of RELS) {
    const r = normalizePattern(rawRel)
    const expected = legacy === null ? (r === p || r.startsWith(p + "/")) : legacy.test(r)
    if (legacy !== null) assert.equal(compiled.test(r), expected, `pathMatches glob ${JSON.stringify(p)} vs ${JSON.stringify(r)}`)
    assert.equal(pathMatches(rawRel, raw), expected, `pathMatches ${JSON.stringify(raw)} vs ${JSON.stringify(rawRel)}`)
    checked++
  }
}
for (const glob of ARCH_PATTERNS) {
  const compiled = compileGlob(glob)
  const legacy = legacyArchRe(glob)
  for (const rel of RELS) {
    assert.equal(compiled.test(rel), legacy.test(rel), `arch glob ${JSON.stringify(glob)} vs ${JSON.stringify(rel)}`)
    checked++
  }
}
assert.ok(checked > 200, `parity corpus too small: ${checked}`)

// `?` and `\` stay literal for override paths but wildcard/separator for arch globs.
assert.equal(pathMatches("a?b", "a?b"), true)
assert.equal(pathMatches("axb", "a?b"), false)
assert.equal(compileGlob("a?b").test("axb"), true)
assert.equal(compileGlob("a?b").test("a/b"), false)
assert.equal(compileGlob("a\\b").test("a/b"), true)
assert.equal(pathMatches("a\\b", "a\\b"), true)

// Exponential glob shapes must stay cheap: 60 globstars against 300 slashes.
const evilGlob = "**/".repeat(60) + "needle"
const deepRel = "a/".repeat(300) + "needle"
const started = performance.now()
assert.equal(compileGlob(evilGlob).test(deepRel), true)
assert.ok(performance.now() - started < 2000, "glob matching must not backtrack")
assert.equal(compileGlob("**/".repeat(60) + "zzz").test(deepRel), false)
assert.throws(() => compileGlob("x".repeat(4097)), /4096/)

// ticketPattern: benign patterns pass, catastrophic shapes are rejected at config parse.
const cfg = (pattern) => `ticketPattern: '${pattern}'\nrules:\n  vend/ticket-ref: error\n`
for (const good of ["\\bKRY-\\d+\\b", "ABC-[0-9]+", "(?:ABC)-[0-9]+", "[A-Z]+-[0-9]+", "a.*b", "x(y|z)?w"]) {
  const parsed = parseConfigText(cfg(good), ".stop-ai-slop.yaml")
  assert.equal(typeof parsed.ticketPattern, "string")
}
for (const bad of ["(a+)+$", "(a|a)*", "(a|aa)+b", ".*.*x", ".*a.*b.*c", "(\\d+)*x", "(a(b*)c)*", "y".repeat(513)]) {
  assert.throws(() => parseConfigText(cfg(bad), ".stop-ai-slop.yaml"), /ticketPattern/, `accepted ${bad}`)
}
assert.throws(() => assertSafeRegexSource("(unclosed", "t"), /unbalanced/)

// A valid ticketPattern still produces the vend/ticket-ref finding end to end.
const findings = detectCommentSlop(["// KRY-42 retry limit"], PROFILES.legacy, false, null, { ticketPattern: "\\bKRY-\\d+\\b" })
assert.ok(findings.some((f) => f.rule === "vend/ticket-ref"), JSON.stringify(findings))

console.log(`patterns: glob parity (${checked} cases), ReDoS bounds and ticketPattern guard passed`)
