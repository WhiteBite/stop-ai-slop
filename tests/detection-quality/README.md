# Small labeled L1 regression set

`node tests/detection-quality/test.mjs` evaluates 24 hand-written synthetic
examples (some adapted from existing self-tests) across six comment rules, with
two positive and two negative examples per rule. A label applies **only to the
named rule**: another rule may legitimately report a finding. Each row is
counted once for that rule: TP/FN for a labeled positive that fires/misses,
FP/TN for a labeled negative that fires/stays silent. The test prints all four
counts and fails on any mismatch; it also exercises the Node `--detbench` CLI
on the positive and negative subsets. The negative subset must cause detbench
to return a miss because the existing detbench format assumes positive labels.
It is intentionally not appended to `detbench-corpus.json`.

This is a small regression set, not a random sample, blind holdout, benchmark of
all rules/languages, or estimate of real-world false-positive rate or precision.
Cases were written with knowledge of the detector and can overlap with existing
tests. They contain no private project data. `node tests/detection-quality/native.mjs <binary>` runs every labeled case
separately through native `--detbench` and asserts the named rule, including
expected silence. Linux was tested locally; this is not proof of cross-platform
behavior, full-project scanning, diff, config or harness behavior. See `docs/BACKLOG.md` (QUAL-01) for the remaining work.

## Exploratory challenge set

`node tests/detection-quality/challenge.mjs [native-binary]` evaluates a separate
48-example synthetic challenge across six rules and four file extensions.
Each row includes a human rationale, including intentional protocol and
compatibility comments that challenge simple heuristics. Labels reflect this
project's interpretation and need independent review; references and URLs in
these examples are fictional. The runner prints TP/FN/FP/TN and individual
label disagreements. It validates inputs and, when given a native binary, fails
on Node/native disagreement; it deliberately does **not** gate on zero label
disagreements. A positive for one rule is not a judgment about other findings.

On Linux Node 18.20.8, 20.20.2 and 22.22.3 the initial three rules produced
`multi-line-comment` TP=4 FN=0 FP=1 TN=3; `vend/step-numbered` TP=4 FN=0
FP=1 TN=3; `vend/generic-todo` TP=4 FN=0 FP=0 TN=4. The added rules produced
`changelog-marker` TP=2 FN=2 FP=0 TN=4; `vend/cross-file-ref` TP=4 FN=0
FP=0 TN=4; `vend/this-function-opener` TP=4 FN=0 FP=1 TN=3. Potential label
disagreements are `multi-why-sql`, `step-protocol`, `change-history-ts`,
`change-history-rs` and `opener-api-rs`. Labels, especially the required-public-
API exception, need independent review before changing a rule. They are not
established rates. The expanded 48 cases had Node/native selected-rule parity
on a Linux Rust 1.88.0 release build; source archives used for local offline
dependencies were not independently checked against crates.io archives.

`node tests/detection-quality/fullscan.mjs [native-binary]` writes each example
as a file and compares the selected rule in the actual CLI JSON report with the
Node entry-level detector. An optional native binary is compared too. This is
not a whole-report silence assertion: other rules can legitimately fire. It
covers simple full-scan invocation without project configuration, diff or hooks;
label disagreements remain reported separately, not converted into accuracy
gates. Linux Node 18/20/22 and native release were exercised; Windows, macOS
and external CI are not confirmed. All examples are synthetic, hand-authored with detector knowledge, and
are not independent, representative or real-project evidence.


`node tests/detection-quality/diff-hook.mjs` exercises all 48 challenge samples
in a real Git fixture via full scan, staged and reference diff, and 48 separate
pre-tool Write payloads. It reports selected-rule TP/FN/FP/TN and surface
mismatches, checks staged/reference agreement for these examples and a rule
override. On Linux Node 18/20/22 full and staged give 22/2/3/21 and pre-tool
6/18/1/23; the latter reports only errors, not warning-level findings. Other
rules may trigger the same payload. These are synthetic, non-independent cases,
not measured production precision or evidence about real agent integrations.
