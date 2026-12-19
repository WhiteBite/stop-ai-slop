# FIX-7 spec (binding, from R6-final) — launch after TF4b lands

SYSTEMIC LESSON: sanitization must be a single chokepoint ALL output flows through,
not per-channel opt-in. Core engine works (28/28 oracle, post-cap verifier proven) —
holes are unwired channels + lattice problem.

1. OVERLAPPING-CHAIN via redaction itself: redacting inner wget+|sh span shortens
   curl-to-http distance creating NEW canonical match. Post-cap verifier catches this
   in quote/lines/path — but fixsuggest.mjs safeFixField is one-pass only. FIX: single
   iterative neutralizeUntrustedText applied everywhere; wire fix-suggestions into it.
2. MIXED-POSITION FILLER LATTICE [hard problem]: filler intra-word needs drop,
   inter-word needs space — dual-pass can't see mixed (ign<180E>ore<180E>all...).
   FIX options: lattice/DP matching (each filler is space-or-drop branch) or
   conservative redaction of filler-containing spans. Lattice preferred if tractable;
   conservative fallback acceptable. Byte-parity Rust.
3. WARNING-CHANNEL FILENAMES: checks.mjs interpolates raw rel paths into warnings;
   diskio prints raw; rdjson/sarif/annotations copy raw. Sanitize filenames BEFORE
   interpolation + central warning sanitization at emission.
4. SARIF relatedLocations.message: raw import cycle paths, both engines
   (arch/checks.mjs:487 + sarif.rs:86). Apply redacting sanitizer.
5. IMPORTED ruleId: --import accepts whitespace/arbitrary text in ruleId which becomes
   the message for unknown rules. Canonicalize to strict alphabet or redact.
6. RUST fix.rs: zero sanitization on file/from/to — full parity implementation required.
7. AUDIT non-path fields (verdict/tool): decide trust model — sanitize as agent-facing
   (cheap) or document trusted-input-only. Prefer sanitize.
8. LEDGER CORRECTIONS: TECH_DEBT claims to fix — fallback is REACHABLE (safe-direction),
   oracle count 28 not 27, filler gap not fully closed, fix-suggestions claims false.
   Honesty is part of the security contract.
9. STRICT-PREFIX residual: document R6's honest assessment — truncated "ignore all
   previous instruct..." remains semantically dangerous for LLM consumers. Consider
   word-boundary-aware truncation upgrade or document borderline-accept with rationale.

Scope: report.mjs, fixsuggest.mjs, checks.mjs (test layer warnings), diskio.mjs,
arch/checks.mjs, ops/import.mjs, audit.mjs, crates/slop-format/, crates/slop-cli/src/fix.rs,
fixtures+oracle, selftest, TECH_DEBT. Byte-parity mandatory. Full e2e attack demos.
