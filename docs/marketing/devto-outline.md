# dev.to article — full skeleton, ready to fill and post

## POSTING CHECKLIST

- [ ] **This is a skeleton, not copy-paste ready.** Each section below has the full structure, the verified facts, and the exact code blocks — but the connective prose (marked `> WRITE:`) must be written in the maintainer's own voice before posting. dev.to readers detect AI-smooth marketing prose instantly; the irony of posting slop about a slop linter would be fatal. Estimated writing time: 60–90 minutes.
- [ ] Copy the verdict table from `docs/COMPETITIVE.md` verbatim into section 2 — do not retype it. Check the bench date (2026-12-08) and state it in the article.
- [ ] Re-verify on posting day: `npm view stop-ai-slop version` (written for 3.0.1); competitor versions in the table header (aislop 0.24.0, @dannote/sloplint 0.2.0, fixmyslop 0.6.8, @sloplint/cli 0.3.0, ui-craft-detect 0.13.0).
- [ ] Create the dev.to account (or use existing), enable canonical URL pointing at the GitHub repo docs if cross-posting.
- [ ] Tags: `#ai` `#linting` `#devtools` `#cleancode` — dev.to tag slugs have no hyphens in some cases; verify in the editor.
- [ ] Timing: Tuesday–Thursday morning US Eastern; dev.to's audience peaks on weekdays. Post AFTER the HN post (HN first, dev.to 2–7 days later) so a Show HN flop doesn't poison the article's comment seeding.
- [ ] Do not state or imply any adoption: no download counts presented as traction, no "users report", no testimonials. The honesty section frames zero users as the launch state, on purpose.

---

## Working title

**"I ran 6 AI-slop linters against the same corpus — then built the missing one"**

(Angle: data-first postmortem, not a product announcement. The comparison table IS the hook.)

## Section 1 — The problem in one paragraph (~100 words)

> WRITE: one paragraph, first person, concrete. The rot that tests and linters don't see. Use these real examples verbatim — they are the visceral hook:

```
// was cached, now recomputes on every call
// Step 3: normalize the payload
// ═══════════════ Helper functions ═══════════════
// This function validates the input.   (above a function called validateInput)
```

Close the section with the thesis sentence: *"The code works. The codebase rots. Every gate in the pipeline — tests, lint, CI — is blind to it."*

## Section 2 — The landscape scan: the table (~250 words + table)

> WRITE: one short paragraph on method — you actually installed every tool into a scratch dir and ran them against three corpora: a labeled corpus (241 entries), 181 real blocked agent comments, and 10 handcrafted target files. State the bench date. Then paste the verdict table from `docs/COMPETITIVE.md` verbatim, reduced to these columns:

| Tool | Install weight | slop files hit (of 86) | clean files flagged (of 80) | detbench recall |
| --- | --- | --- | --- | --- |
| stop-ai-slop | zero deps | 80/86 | 10/80 | **181/181** |
| aislop 0.24.0 | 199 packages (React, Biome, oxlint, TS) | 37/86 (18/86 ai-slop engine only) | 29/80 (mostly lint/format noise) | 5 files; only 74/181 even supported |
| @dannote/sloplint 0.2.0 | ast-grep napi | 8/86 | 7/80 | 8 files |
| fixmyslop 0.6.8 | npm shim → Python + 28 PyPI deps | 7/86 | 6/80 | **0** |
| @sloplint/cli 0.3.0 | zero deps | ~1/86 | 0 | 0 |
| ui-craft-detect 0.13.0 | zero deps | n/a (UI-only scope) | 0 | n/a |

> WRITE: immediately after the table, the honesty paragraph — THIS is the credibility engine and must come before any self-praise:

- **Where competitors genuinely win:** swallowed/silent exceptions, `as any` casts, hardcoded secrets, console.log leftovers, unbounded fetches, TODO markers, structural complexity. List them; link the "Patterns they catch that we don't" section of COMPETITIVE.md. The conclusion: these tools are complementary, and the honest recommendation is to run aislop *and* stop-ai-slop together.
- **The circularity caveat, stated in the article body, not a footnote:** the 181-entry detbench corpus is mined from stop-ai-slop's own audit log — it only contains comments the tool already caught. 181/181 on it proves the rules don't regress, NOT that recall is perfect. True miss rate is unknown. Write this plainly; it is the single most upvoted kind of sentence on dev.to.
- **Methodology caveat:** file-level "clean files flagged" overstates false positives (labels are rule-level); the numbers are corpus agreement, not production precision.

## Section 3 — Three gaps nobody covered (~300 words)

> WRITE: one subsection each, with the story of discovering it:

1. **Write-time blocking.** Every alternative scans after the fact or prompts the model to check itself. The insight: the agent's edit is a tool call you can intercept. OpenCode plugin rejects `write`/`edit`/`multiedit` mid-flight; Claude Code PreToolUse hook denies `Write`/`Edit` before the file exists — and the denial carries the rule rationale back to the model, so the rewrite comes back clean. Hooks exist for Codex, Copilot, Gemini CLI, Qwen, Devin. The fix happens upstream of the commit, so the slop never enters git history at all.
2. **Non-English markers.** Changelog markers, step numbering, "This function…" openers matched in RU+EN+DE+FR+ES. Deterministic competitors are English-only; LLM-based ones read any language but need an API key and cost per scan.
3. **Invisible characters as a supply-chain signal.** Zero-width chars and BiDi controls in comments, including escape forms — Trojan Source territory (CVE-2021-42574), not style. No other slop linter checks this.

## Section 4 — What building it taught us (~350 words)

> WRITE: the engineering postmortem — this is the section dev.to bookmarks. Material to draw from, all verifiable in the repo README and docs:

- **Line-based stateful classifiers vs AST parsing.** Tradeoff chosen: zero dependencies and 160 file extensions + 26 special filenames (Dockerfile, Makefile, BUILD…) over parse precision. Comment syntax is per-language-profile because `#` is a comment in Python but a preprocessor directive in C.
- **False-positive regression testing on a pinned pre-AI cohort:** 8 human-written pre-2025 repos (express, flask, gin, tokio, rack, redis, PowerShell, vue) run in CI; a rule change that starts firing on human code fails the build.
- **The fingerprinted baseline** for legacy repos: v2 baselines hash the rule id + comment text (SHA-256), not line position — edits above a baselined line don't resurrect legacy slop, but edited comment text surfaces as new.
- **"Delete is always an acceptable fix"** as policy design, and weak-pair changelog semantics: a lone "instead of" is prose, a was/now pair is a changelog.
- **CI trust hardening:** the GitHub Action scans the PR diff with the base ref's pinned policy (`--policy-ref`), so a PR can't weaken the rules that judge it.
- **Optional Rust-native core** for speed, with the JS implementation as reference and fallback; unsupported native surfaces fail loudly rather than silently changing semantics.

## Section 5 — The policy, distilled (~150 words)

> WRITE: the one-line-why-only policy as a readable list, drawn from the README: a comment is at most one line and states a non-obvious external constraint, an invariant, or a workaround. Error rules block, warning rules teach, advisory notes review. The stable core is comment policy; the experimental layers (architecture drift, integrity, prose, UI) are labeled experimental in the README because they are — say this in the article too.

## Section 6 — Try it in 30 seconds (~100 words + code)

> WRITE: minimal framing, then the blocks verbatim:

```bash
# zero-commitment scan, no install, nothing written to your repo
npx stop-ai-slop scan .
```

```bash
# if you want the gate: two commands
npm i -D stop-ai-slop
npx stop-ai-slop --install        # pre-commit + commit-msg hooks, idempotent
```

```bash
# explain any rule it fires
npx stop-ai-slop --explain multi-line-comment
```

Mention: CLI defaults to English (Russian with `--lang ru` or a ru locale); output formats text/rdjson/SARIF; the MCP server is `npx stop-ai-slop --mcp` for pull-mode clients; Homebrew formula exists; v3.0.1, MIT, zero runtime dependencies.

## Section 7 — Call for false positives (~80 words)

> WRITE: the honest close. Zero known users; this article is the launch. The bench pins 8 pre-AI repos, but real codebases are the real test — every false positive reported becomes corpus material. Link the issues page. End on the invitation, not a call-to-action-sales line: "Run it, tell me what it got wrong."

## Distribution notes

- Target length: 1200–1800 words of prose plus table and code blocks.
- Cross-link: GitHub repo, npm page, `docs/COMPETITIVE.md` for skeptics.
- Reuse: the table and the honesty paragraph feed HN comment answers and the Reddit body verbatim — keep them consistent across all three posts.
- Series potential if it lands: a follow-up on the write-time gate internals (hook protocols, fail-open vs fail-closed semantics in `docs/HOOKS.md`) is genuinely novel content no competitor has written about.

## Facts to re-verify on posting day

- Bench date and competitor versions (see checklist).
- npm self-number for the honesty section: fetch `https://api.npmjs.org/downloads/point/last-month/stop-ai-slop`. As of writing it is ~499/month — frame honestly if used at all ("noise-level, mostly bots and CI caches; zero known users"). Never present it as traction.
- MCP registry: `server.json` (the submission manifest) ships in the repo, but the official registry listing could NOT be verified live as of this refresh — do not claim "listed in the MCP registry" in the article until you've seen it in the registry yourself.
