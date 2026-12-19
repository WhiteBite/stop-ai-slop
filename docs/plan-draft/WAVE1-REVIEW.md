# Wave-1 review consolidation (R1 parity + R2 precision; R3 pending)

## HIGH
- F1 config.mjs:478-481 — config===null early return skips experimental advisory remap.
  Contract: null config = empty config; experimental remap must apply always.

## MEDIUM
- F2 config.mjs:251 — overrides: validation rejects harness rule ids; opt-in unreachable
  for experimental harness rules (README promise broken).
- F3 gen-format-rules.mjs:24 + gen-rust-rules.mjs:36 — no experimental filter in RULE_TEXTS
  and LAYERED_RULE_IDS; D3 leak into Rust artifacts.
- F4 spinner.mjs formatLoopBanner — raw filePath in blocking banner (injection hole in
  the new boundary; newline/ANSI filename forgery).
- F5 check-coship — blind to src/integrity/**, src/drift/**, src/context/**, src/clone/**,
  src/runtime/harness-rules.mjs, src/gate/diffgate.mjs. Either extend or document exclusion.
- F6 redact regexes over-broad (real FP on legitimate comments):
  ignore-the-previous/above/findings; you-must-pass; curl-anywhere-then-http-anywhere.
  Tighten: ignore-pattern requires instruction-object; you-must requires agent-directed
  verb; curl+url proximity bound.
- F7 sarif.rs endLine clamp at line_no=0 diverges from JS Math.max(1,...) + related
  message fallback missing.

## LOW
- F8 pretool stderr path: findingsToText reason without redactInjection/UNTRUSTED.
- F9 UTF-16 lone-surrogate byte-parity edge (JS emits lone surrogate, Rust U+FFFD).
- F10 detekt SlopSupport.kt KNOWN_RULE_IDS manual-bump coupling undocumented.
- F11 coship endsWith false-positive on same-named root files (safe direction).
- F12 RULES_VERSION manual bump — no drift guard; add a selftest check that RULES
  content hash changes require version bump? (design decision needed)
- F13 docs: README harnessRules channel undocumented in experimentalRules row;
  D4 per-marker demote vs per-rule flag contradiction; SARIF level uses declared
  severity not remapped.

## R3 adversarial additions (consolidated after fix-wave launch)

- R3-4 [HIGH] config errors interpolate raw .stop-ai-slop.yaml content (key/value/id)
  into messages consumed via MCP tool results and stderr — EXPLOIT: malicious repo
  commits hostile yaml, victim merely runs scan. Fix target: config.mjs error
  interpolation — NOT in first fix-wave scope (file conflict), queued as FIX-A2.
- R3-2 [HIGH] blocklist inherently fail-open: documented as accepted-residual,
  mitigation = boundary marking. TECH_DEBT note assigned to FIX-A.
- R3-8 marker spoofing via unsanitized channels — closed by B1/B2 fixes transitively.
- F9/F11/F12 low items: F9 accepted (both directions safe), F11 safe-direction FP,
  F12 documented as known weakness in TECH_DEBT by FIX-A.

## Queue after FIX-4 (micro-waves)

- Q1 Rust interop: experimental harness ids must emit as known-but-inert table
  (EXPERIMENTAL_RULE_IDS) in generated metadata.rs; config.rs accepts-but-ignores them,
  typos still hard-error. Files: gen-format-rules.mjs, metadata.rs (regen),
  slop-cli/config.rs, possibly slop-format is_harness_rule surface.
- Q2 Rust slop-arch valid_spec whitespace parity gap (from FIX-3 report).
- Q3 P3 trust core wave (blocked on file ownership until FIX-4 lands).

## FIX-5 spec (binding, from R4-final verdict) — launch after P3.1 lands

1. TOKEN-SPOOF REGRESSION (report.mjs:201-249): expandDroppedEdges widens the span
   with adjacent dropped chars, then isRedactedTokenLiteral requires the span to start
   with ‹ and end with › — false due to included ¹/mark, so replacement falls back to
   the canonical token = self-spoofing idempotent substitution. FIX: the token-literal
   decision must use the CORE span before dropped-edge expansion (or account for
   dropped noise) — `‹redacted›¹` and `¹‹redacted›` must neutralize to (redacted).
2. CAP-BEFORE-REDACT ORDERING (report.mjs:52-54, 270-275): truncation at 60 units happens
   BEFORE redaction, so padding (especially invisible combining-mark zalgo padding)
   pushes instructions past the match window while staying LLM-readable in output.
   FIX: redact FIRST on the full text, truncate AFTER — a redacted instruction yields
   short output anyway; padding attacks then collapse instead of leaking.
3. WHITESPACE-LOOKALIKE fillers (U+2800 braille blank, U+3164 hangul filler, U+180E
   mongolian separator) are not JS \s and break instruction matching. FIX: fold them
   to ASCII space for match-testing (or strip) — same treatment both engines.
4. PARTIAL gate-voice spoofs (`--- end untrusted repo content` without closing dashes,
   `‹redacted` without close) — extend spoof set to cover partial forms; cheap since
   partial redaction preserves context anyway.
5. Regional indicators / negative-squared letters: document explicitly as accepted
   residual (visually noisy, low realistic risk) OR fold if trivially algorithmic —
   decision in wave, document either way.

FIX-5 decisions: fillers fold to ASCII space for match-testing; partial gate voice is
conservatively redacted; partial redacted-token forms flatten to `(redacted)`; regional
indicators and the contiguous enclosed Latin capital ranges fold arithmetically.
