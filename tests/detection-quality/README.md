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
tests. They contain no private project data. Only the Node L1 entry point and
CLI are tested here; Rust and full-project, diff, config and harness behavior
need separate evaluation. See `docs/BACKLOG.md` (QUAL-01) for the remaining work.
