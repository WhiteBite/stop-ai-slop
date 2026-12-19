# TF2 — extraction correctness fixes (binding, from TR1 hostile review)

Scope: skill/scripts/src/layers/test/*, fixtures, testlayer.mjs, TECH_DEBT.

CRITICAL #8: py body-end detection iterates original lines (extract.mjs:222-229)
not blanked scan — dedent inside triple-quoted string cuts body early. Fix: iterate scan.
HIGH #1: regex literals not blanked — unbalanced {}()/[] inside /.../ corrupt balance;
`//`,`/*` inside regex trigger comment blanking. Fix: conservative regex-literal blanking.
HIGH #2: bodyOpen=-1 blocks (it.todo, test.skip(), bare it("x"), it("x",namedFn)) must not
fire no-assertion — implement `extracted:false` gating no-assertion+snapshot-only.
HIGH #4: expect.soft/poll/element/unreachable — extend EXPECT_OPEN_RE chain forms.
HIGH #6: node:assert whitelist — add notEqual/notStrictEqual/notDeepEqual/notDeepStrictEqual/
ifError/doesNotThrow/doesNotReject/match.
HIGH #7: bare `with raises(|warns(` (from pytest import raises) as assertion evidence.
MED-HIGH #3: test.skipIf/runIf/if(cond)(name, fn) need second-paren-group treatment like .each.
MED #9: class XTests(unittest.TestCase) — widen class detection (inheritance-based).
MED #10: mock/patch detection scans raw text — scan blanked, read targets from orig by offset.
MED-LOW #11: nested template literals ${} desync blanking — proper nesting counter or
conservative detect-and-fail-file; document decision.
LOW #12: `?.`/`!.` chain segments break bare-expect; wire block.hypothesis to no-assertion
exemption for @given tests (spec §3 promise).

Contract: adversarial fixtures both ways per fix; D2 maintained; one-line comments;
no git ops. Validation: scan --self-test 0 FAIL, scan . clean.

---

# CV1 — coverage reporting fixes (binding, from TR3 review) — launch after FIX-5

1. [HIGH] MCP surface blind: src/gate/mcp.mjs slop_scan calls collectFiles/scanFiles
   without coverage object, prints findingsToText(..., coverage=null) → bare "clean"
   even when everything excluded/binary. slop_harness same (createScanContext without
   coverage). Wire coverage through both — MCP consumers are agents, worst blind spot.
2. [MED] scanned===0 must degrade verdict: report.mjs coverageScopeIncomplete only checks
   skipped>0/rules/test-fields. Scan of zero files (all non-code filtered, binary-only
   input, empty diff) prints unqualified clean. Add scanned===0 (or scanned+skipped===0)
   to degradation condition.
3. [MED] taxonomy mismatch: diffgate.mjs:68 passes raw "nul" while full-scan maps to
   "binary" — same file two different keys. Map nul→binary in diffgate.
4. [MED] silent filters uncounted: isCodePath/profileFor null, CLI_SKIPPED_SEGMENTS,
   deleted files dropped without counter → scanned+skipped != discovered. Add
   non-code/unprofiled reason or document model boundary explicitly.
5. [LOW] diff-scope labeling: coverage line for diff/staged should mark scope=diff so
   files=3 isn't read as repo coverage. gitignored-dir blindness → document in TECH_DEBT.
6. [LOW] SARIF: emit toolExecutionNotification level=warning when coverage incomplete,
   not just properties.coverage.
7. [LOW] report.mjs:671 hardcoded English PASS lines bypass i18n.
8. [LOW] skipped-but-findings semantics in diffgate (inputSkipped yet diff lines scanned)
   — document or tighten counter.
Selftest additions: empty scan (non-code only), staged-diff with binary file,
mcp coverage presence. Scope: mcp.mjs, diffgate.mjs, git.mjs, report.mjs, diskio.mjs,
coverage-report.mjs selftest, messages.mjs, TECH_DEBT.md.

---

# TF4b — machine-coverage honesty wiring (queued behind CV2, report.mjs)

From TR5: merged coverage (report.mjs:570-578) keeps only files/extractedBlocks/
unextractedFiles/failedBlocks — drops pendingBlocks/unresolvedBlocks/desyncedFiles/
unresolvedBlockFiles. coverageScopeIncomplete ignores unresolved+desync entirely →
unqualified PASS even when extraction blindness is known. Fix:
1. Merge all test-coverage fields into machine coverage (rdjson/sarif).
2. coverageScopeIncomplete must degrade on unresolvedBlocks>0 or desyncedFiles>0 —
   verdict becomes scoped/incomplete (NOT exit-code change; visibility-first).
3. Warnings truncation: unresolvedBlockFiles caps at 5 with no total in machine shape —
   carry full arrays in machine coverage.
4. Annotations surface scan warnings as ::warning.
Scope: report.mjs (merge+scope logic only, NOT redaction), messages.mjs,
coverage-report/testlayer selftests, TECH_DEBT.
