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
