# Reddit posts — refreshed, ready to post

## POSTING CHECKLIST

- [ ] Re-verify numbers on posting day: every competitive figure comes from `docs/COMPETITIVE.md` (dated 2026-12-08). If it's more than ~3 months stale, either refresh the bench or state the bench date in the post (honesty beats freshness).
- [ ] Post the r/programming text post FIRST from the maintainer's personal account (must have some karma/age — r/programming filters new accounts hard).
- [ ] Timing: Tuesday or Wednesday, 9–11 am US Eastern (peak US+EU overlap).
- [ ] Cross-post the r/ClaudeAI variant **at least 24 hours later** — never same body to multiple subs same-day (spam filters + mods notice). One community per day maximum.
- [ ] Never claim users, downloads, or adoption anywhere in post or comments. The frame: "I built this, here's the bench, try it in 30 seconds."
- [ ] Answer every false-positive report in-thread — each one is bench material, and the thread behavior is itself marketing.

---

## r/programming (text post) — post first

**Title:** I compared 6 AI-slop linters hands-on, then built the one thing none of them had: blocking the agent's write, not scanning after the fact

**Body:**

A year into writing code with AI agents, my repos accumulated a specific kind of rot that tests and linters don't see: comments. Multi-line narrative blocks restating the diff, `// was cached, now recomputes` changelogs, `// Step 3: normalize the payload` filler, banner dividers, `TODO` with no ticket. The code works; the codebase rots.

So I collected the "slop linter" landscape and actually installed them — aislop, fixmyslop, two different packages both called sloplint, ui-craft-detect — and ran them all against the same corpora. Full methodology and tables: [docs/COMPETITIVE.md](https://github.com/WhiteBite/stop-ai-slop/blob/main/docs/COMPETITIVE.md). The short version:

- **aislop** is the most complete competitor but installs **199 transitive npm packages** (it bundles React/Ink, Biome, oxlint, TypeScript) and on comment-shaped slop it caught 37/86 slop files while flagging 29/80 clean files — mostly lint/format noise. Its actual ai-slop engine: 18/86.
- On a corpus of 181 real blocked agent comments, the best competitor caught 8 files. One caught zero.
- **None of them block the edit while the agent is making it** — they scan after the fact or ask the model to grep its own output.

What they're genuinely better at: code-level slop. Swallowed exceptions, `as any`, hardcoded secrets, console.log leftovers, unbounded fetches. My tool sees none of that, and the doc says so in detail. These tools are complementary, not rivals.

So I built [stop-ai-slop](https://github.com/WhiteBite/stop-ai-slop): a zero-dependency Node scanner enforcing one policy — *a comment is at most one line, and only states a non-obvious external constraint, invariant, or workaround*. The git history of a line belongs in the commit message, not above the line. It gates the write itself: an OpenCode plugin rejects the edit mid-flight, a Claude Code PreToolUse hook denies `Write`/`Edit` before the file exists, and there are hook configs for Codex, Copilot, Gemini CLI, Qwen and Devin, plus pre-commit, a GitHub Action, and an MCP server.

Other things it does that came out of the comparison: markers matched in RU/EN/DE/FR/ES (deterministic competitors are English-only), zero-width and BiDi invisible-character detection (that's Trojan Source supply-chain territory, not style), a fingerprinted baseline for legacy repos, and false positives pinned against 8 pre-2025 human-written OSS repos in CI.

Two honest caveats, because they matter:

1. The recall corpus (181/181) is mined from my own gate's audit log — it's conditioned on my own detection. It proves no regressions, not absolute recall. I don't know my true miss rate.
2. The stable core is comment policy only. There are experimental layers beyond it (architecture, integrity, prose) and they're labeled experimental because they are.

Try it in 30 seconds, nothing to uninstall:

```
npx stop-ai-slop scan .
```

Zero known users so far — this post is the launch. What I want most: run it on your repo and tell me what it flagged that you'd keep. False positives from real codebases are worth more than stars. v3.0.1, MIT.

---

## r/ClaudeAI variant — post next day, different body

**Title:** A pre-write hook that blocks AI comment slop in Claude Code — the file never gets written

**Body:**

Claude Code users know the output pattern: `// Step 1: validate input`, `// was X, now Y`, five-line comment blocks restating the function. I got tired of reviewing it out and built a PreToolUse hook that scans the `Write`/`Edit` payload *before* the file is written and denies the call — the rule rationale goes back to the model, which rewrites without the slop. There's also a PostToolUse hook that feeds findings on written files back via stderr.

Zero dependencies, deterministic, no LLM, no API key, sub-second. Markers in RU+EN+DE+FR+ES. It's the same scanner behind a pre-commit hook, GitHub Action, OpenCode plugin, and MCP server — one rule table is the single source of truth for all surfaces.

Install: `/plugin marketplace add WhiteBite/stop-ai-slop` then `/plugin install stop-ai-slop`. Or try the scanner with zero commitment: `npx stop-ai-slop scan .`

Repo: https://github.com/WhiteBite/stop-ai-slop — the honest caveats (narrow scope on purpose, recall corpus conditioned on self-detection, zero users so far) are in the r/programming post and in the README's comparison doc. What I'd love in comments: "here's a comment it flagged that I'd keep."

---

## r/webdev variant — optional, day 3, only if the first two landed without hostility

**Title:** AI agents write working code with rotting comments — I built a zero-dep gate that blocks the slop at write time

Reuse the r/programming body but compress the competitive section to three lines and expand the "what it catches" examples with concrete before/after snippets from the repo README. Do not copy-paste the body verbatim — Reddit's spam detection catches exact reposts across subs.

## Posting notes (unchanged wisdom, still true)

- Answer every FP report in-thread; each one is bench material.
- Do not argue with "just write better prompts" comments beyond one polite reply — they convert nobody.
- If a thread turns into "all AI coding is slop" discourse, stay out of it; the tool is for people who use agents, not a referendum on them.
