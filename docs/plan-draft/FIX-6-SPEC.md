# FIX-6 spec (binding, from R5-final verdict) — launch after P3.2 lands (report.mjs ownership)

1. CAP-SUFFIX MANUFACTURING [architectural must-fix]: redact→cap order lets glued
   suffix chars block matching pre-cap while truncation strips the suffix, MANUFACTURING
   a canonical instruction in emitted bytes. Proof: "x"*24+" ignore all previous
   instructions"+"X"*100 → cap at 60 emits exact phrase. Hits quote/lines/path channels
   AND real file paths in scan output. FIX: invariant is "final emitted bytes after ALL
   transformations contain no injection match". Implement post-cap verification pass —
   careful: naive second redactInjection flattens the generated token; use sentinel or
   match-only detection of non-token matches, then re-redact/neutralize. Alternative
   acceptable design: word-boundary-aware cap or fold-then-cap-then-verify loop.
   Oracle needs negative cases: prefix + instruction + glued-suffix + long tail, for
   quote/lines/path channels. Rust byte-parity mandatory.

2. INTRA-WORD FILLER GAP [residual-class but under-documented]: fillers inside a word
   (ign<U+180E>ore) fold to space and break the word — no match. Decide: second match
   pass with drop-filler semantics, or precise ledger documentation. Implementer judgment;
   the six in-table codepoints are the dangerous ones.

3. SOFT HYPHEN U+00AD + variation selectors U+FE00-FE0F breaking tokens: either extend
   fold/drop tables or explicitly add to ledger residual. Cheap to fold — prefer fixing.

4. --fix-suggestions RAW CHANNEL [boundary-policy gap]: fixsuggest.mjs emits raw
   from/to in JSON including cleaned instruction text. Decide: sanitize as data (machine
   contract consumers?) or documented accepted residual. Note the "to" field actively
   strips zero-widths making instructions CLEANER — at minimum document, preferably mark.

5. --audit RAW filePath [boundary-policy gap]: audit.mjs uses sanitizeQuotedSnippet not
   sanitizeRepoPath for filePath. Fix to sanitizeRepoPath — trivial, no policy question.

Scope: report.mjs, crates/slop-format/src/lib.rs, fixsuggest.mjs, audit.mjs,
tests/fixtures/injection/, selftest/checks/injection.mjs, TECH_DEBT.md.
Validation: self-test 0 FAIL, scan clean, cargo gnu slop-format green, live e2e attacks
per vector demonstrating closure.
