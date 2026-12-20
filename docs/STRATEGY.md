# Strategy decision — 2026-05

Decision owner: maintainer. Process: 3 independent strategy agents (evidence, market,
engineering-economics) unanimously recommended retrenchment; 3 hostile critics attacked
that consensus; the maintainer made the final calls. This document is the binding result.
It supersedes contradictory implications in ROADMAP / V3_SPEC / REMAINING_WORK where they
conflict; those documents get aligned in the first execution wave.

## Mission

Detect and gate the patterns of AI-generated slop across everything an agent produces:
code, comments, prose, config, UI, docs. Not a comment linter, not only a
fake-completion oracle. The breadth already built (8 layers) is the scope; the job now
is validation and quality of what exists, not new surfaces.

## Runtime direction: Rust is the target, Node is legacy

Node is the legacy implementation. Rust is the target runtime. Direction of travel:

1. Rust reaches full CLI/mode parity and becomes the primary shipped artifact
   (single binary, no Node requirement).
2. Node remains the reference implementation and fallback during migration; semantic
   changes land in both until parity is complete, then Node freezes.
3. Hook-path performance gap must be closed before Rust-primary: measured native
   `--staged` is slower than Node (444ms vs 363ms) because Git subprocess overhead
   dominates, not because of Rust itself. Full-scan native is already ~2.2x faster.
4. The generator/oracle parity machinery is the migration's critical asset and is
   maintained until cutover, then retired with Node.

## Execution status — v3.0.0 preparation, 2026-12-10

Waves 0-5 are done in the tree. "Done" means the planned implementation and its
in-tree validation landed; it does not erase the release-operations decisions
called out in `docs/release-notes-v3.0.0.md` and `docs/TECH_DEBT.md`.

- **Wave 0 — alignment and honesty:** public copy now separates stable comment/security
  enforcement from experimental harness layers; unsupported or removed surfaces are
  documented instead of implied parity.
- **Wave 1 — cut execution:** the unreleased weak surfaces in the cut list above were
  removed. Because none of them shipped in npm v2.1.2, there is no public migration
  path to preserve.
- **Wave 2 — fail-loud contract:** warnings are a first-class output channel,
  infrastructure failures carry actionable error codes, hook/parse/git/read failures
  no longer masquerade as clean scans, and config validation is strict by default.
- **Wave 3 — Rust migration:** the Rust workspace covers the main CLI, scanner,
  baseline/fix, harness layers, UI/prose, receipts/mutation, MCP and installer/doctor
  surfaces, pinned by generated oracles and differential fixtures. The remaining
  exceptions are explicit in `docs/NATIVE_MODE_MATRIX.md`; they are not accidental
  parity claims.
- **Wave 4 — Windows and integration coverage:** native hook paths, bounded filesystem
  behavior, verify/mutation support, Unicode/process handling, install/uninstall/doctor
  and CDP render coverage landed across the platform matrix.
- **Wave 5 — packaging and release pipeline:** the npm shim and six optional
  platform-package layout are in place, and `native-artifacts.yml` builds, smokes,
  checksums, attests and uploads six native archives on tags. Publication of the six
  npm platform packages is still a release-operations step, not something this status
  section claims has already happened.

## Kotlin/detekt: maintenance-only canary

No new features. CI triggers only on detector-semantics or detekt changes. It is the
small independent implementation validating core L1 semantics, and a distribution
channel into Kotlin builds. Revisit if parity maintenance pain outlives frozen semantics.

## Expansion discipline (2026-12 revision)

The 2026-05 freeze is superseded by a new maintainer decision: expansion resumes
under the discipline below. The freeze text is retained as the historical record of
what it replaced; where freeze and discipline conflict, the discipline wins.

### Historical: freeze (ratchet, not prohibition), 2026-05

No new rules, layers, adapters, CLI flags, harnesses, trust machinery, or research
surfaces. Allowed: correctness fixes, FP calibration, migration completion, validation
of existing surfaces against real clients, deletions, documentation. Experimental/lab
work may exist in-tree but must not become public product commitments, parity
obligations, or release blockers.

### D1. LLM-signature filter — the gate every rule passes first

The question: would attentive human-written code, no LLM involved, trigger this rule?
If yes, the rule is out of scope regardless of its FP rate. We are not an axe/biome/
eslint bundle. Exception: the security/integrity rules of the existing layer, which
are already justified.

### D2. Per-rule acceptance contract (deterministic merge-gate)

Every new rule must have, before merge:

- at least 3 positive fixtures and at least 5 negative fixtures, of which at least
  2 are adversarial near-misses
- bench cohort delta of 0 on the human corpus
- warning or advisory severity at birth; promotion to error happens one rule at a
  time, with per-rule precision evidence (the existing V3_SPEC 95% bar)

Agent reviewer loops are advisory on top of this contract, not a replacement.

### D3. Parity-deferred tier

New experimental rules live JS-only and stay out of rule-catalog.json, Rust and
Kotlin until promotion. Promotion pays the full parity tax one rule at a time;
otherwise the port pipeline, not the rules, decides what ships.

Rule ids are stable across promotion: an experimental rule keeps its exact id
when promoted, and promotion flips only the `experimental` flag in one place.
Baseline fingerprints hash the rule id, so an id change would invalidate every
grandfathered finding and unmask legacy slop across all consumers; promotions
must never do that. Genuine renames follow the deprecated-alias policy in
docs/TECH_DEBT.md. The experimental axis is unified: table rules and layer
rules (src/layers/*/rules-*.mjs, all merged into HARNESS_RULES) share the same
flag and the same advisory/drop semantics through applyRuleConfig.

### D4. Marker TTL

Phrase markers carry `introduced:`/`lastConfirmed:` metadata. A marker unconfirmed
on a fresh corpus for 6 months is demoted to experimental and then removed — the
AGENTS.md removal table made executable.

### D5. Noise budget

Findings-per-10kLOC is measured on real repositories, not only the pinned corpus.
Rules exceeding the budget are demoted; aggregate FP, not any single rule, is what
kills the product.

### D6. Ordering by evidence, not by catalog

Comment-slop is won territory; additional comment rules are polishing a victory.
The new value is in test-slop and structural rules — they land first, and their
bypass requires writing real code rather than rephrasing a comment.

## Cut list — deleted before v3 ships (unreleased surfaces, no migration cost)

Status: executed; the entries below are retained as the decision record.

- `slop_mcp_lint` vacuous trigger rule (`TRIGGER_RE` matches ordinary function words);
  the hidden-unicode check folds into existing security scanning
- trusted-receipt v2 key-ceremony machinery (`--attest*`, keyring/challenge/expect
  flags, `--dev-keygen`, `--issue-challenge`) — no external signer/consumer exists;
  v1 receipts and receipt-aware stop-check stay
- `--diff-test` (in-process trusted JS execution without sandbox or deadline)
- prompt-guard epistemic vibes (sycophancy/confirmation-trap regexes); shell-tamper
  detection folds into integrity/stop-check if not redundant
- `--trend`/`--record`/`--trend-file` — no evidence of operational use; recreatable

Kept: verify/check-receipt v1, receipt-aware stop-check, diff-scoped mutation
(experimental labeling), UI static/wiring/render machinery (frozen, no new taste rules),
ecosystem folded into doctor rather than shipped as its own public surface.

Deletion method: archive tag `archive/pre-v3-research` first, then separate green PRs,
no tombstones, no migration theater.

## Validation posture

- The product claims only what is measured. Public copy must distinguish stable
  surfaces (validated) from lab surfaces (experimental) — README honesty pass is part
  of wave 1.
- Integrity rules promote to error/default-blocking one at a time, per-rule precision
  evidence required (V3_SPEC 95% bar). The dogfood config must not downgrade a rule
  that public copy calls blocking.
- External adoption is an organizing goal as of the 2026-12-20 amendment: the
  expansion recon evidence (stop-ai-slop ~449 dl/month vs aislop ~47k, slop-scan ~35k;
  sticky agent-recommendation priors closing the first-mover window) shows distribution,
  not detection inventory, is the binding constraint. Invoking market-marginalization
  risk to justify expansion while declaring adoption optional was internally incoherent;
  this amendment resolves it in favor of the market posture. The maintainer remains a
  proven user; distribution work (skills.sh, plugin directories, llms.txt, smoke matrix)
  is a first-class wave, not an afterthought.

## What this rejects

- Plugin-platform expansion (no users, unvalidated integrations multiply dishonestly)
- Status quo multi-implementation parity firefighting as a permanent state
- Fake-completion-oracle hero positioning (credibility trap: adversarial claim with
  accidental-pattern implementation, crowded niche, harness vendors own execution
  evidence)
- Deleting verify/mutation wholesale (they are the coherence of the agent-harness
  thesis)
- One-shot deletion waves (they destroy the green validation signal needed to delete
  safely)
