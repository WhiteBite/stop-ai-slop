# Show HN draft — stop-ai-slop

## POSTING CHECKLIST (do these in order, then post)

- [ ] Re-verify the numbers on posting day: `npm view stop-ai-slop version` (written for 3.0.1) and skim `docs/COMPETITIVE.md` — every competitive figure below comes from that file, dated 2026-12-08. If the bench is older than ~3 months when you post, say so or refresh it.
- [ ] Post as **Show HN** from the maintainer's own HN account. Title exactly: `Show HN: Stop-ai-slop – zero-dependency linter that blocks AI comment slop at write time`
- [ ] Link: https://github.com/WhiteBite/stop-ai-slop
- [ ] Timing: Tuesday–Thursday, 8–10 am US Eastern. Do not resubmit if it doesn't catch; HN allows one repost after a week via the "invite" mechanism only.
- [ ] Be online for the first 3–4 hours and answer every comment in first person. Expected questions and honest answers are at the bottom.
- [ ] Do not mention downloads, stars, or adoption anywhere — there are no known users. The frame is "I built this, here's the bench, try it in 30 seconds".

## Title

Show HN: Stop-ai-slop – zero-dependency linter that blocks AI comment slop at write time

## Post body

If you write code with AI agents, you know the comments: multi-line narrative blocks restating the diff, `// was cached, now recomputes`, `// Step 3: normalize the payload`, banner dividers, markdown headers inside comments, TODOs without tickets. Tests pass, lint passes — and the codebase rots anyway.

I built stop-ai-slop to block that at the moment it happens. It's one Node scanner with zero npm dependencies — no LLM, no network, no scoring threshold — enforcing a single policy: a comment is at most one line and states a non-obvious external constraint, an invariant, or a workaround. The retelling of a diff belongs in the commit message.

The one thing it does that the other slop linters I compared don't: it gates the **write**, not just the commit. An OpenCode plugin rejects `write`/`edit`/`multiedit` while the agent is making the edit; a Claude Code PreToolUse hook denies `Write`/`Edit` before the file is touched. Same idea wires into Codex, Copilot, Gemini CLI, Qwen and Devin hooks, plus pre-commit, a GitHub Action, and an MCP server. Most alternatives scan after the fact or ask the model to run grep on its own output.

Some details for the skeptics:

- I ran six slop detectors hands-on against the same corpora. On 181 real agent-slop comments, stop-ai-slop catches 181/181; the best competitor caught 8 files. The honest caveat: that corpus is mined from my own gate's audit log, so it's conditioned on my own detection — it proves I don't regress, not that I catch everything. Methodology and full tables: https://github.com/WhiteBite/stop-ai-slop/blob/main/docs/COMPETITIVE.md
- The heaviest competitor installs 199 transitive npm packages (it bundles React/Ink, Biome, oxlint, TypeScript). Mine installs zero. On *code-level* slop — swallowed exceptions, `as any`, hardcoded secrets — competitors genuinely beat me; the doc lists exactly what they catch that I don't. I consider the tools complementary, not rivals.
- False positives are pinned against 8 pre-2025 human-written repos (express, flask, gin, tokio, redis, …) in CI, so a rule change that starts firing on human code fails the build.
- Natural-language markers are matched in Russian, English, German, French and Spanish — deterministic competitors are English-only, and I wanted the gate usable on non-English codebases.
- It also flags invisible characters — zero-width and BiDi controls, including escape forms. That's a supply-chain signal (Trojan Source), not a style issue.

Honest limitations: it's deliberately narrow — the stable core is comment policy only. The repo has experimental layers beyond that (architecture drift, integrity checks, prose linting) and they are labeled experimental in the README because they are. DetBench's circularity caveat is stated above. There is an optional Rust-native binary for speed, but the JS implementation is the reference and the fallback.

Try it in 30 seconds, no install commitment:

```
npx stop-ai-slop scan .
```

MIT. What I'd most like from HN: run it on your own repo and tell me what it flagged that you'd keep. False positives from real codebases are worth more to me than stars.

## Anticipated questions — honest answers

- **"Why not just ESLint rules?"** ESLint comment rules are style-only (position, capitalization, TODO vocabulary). None of them detect changelog narration, step numbering, or multi-line restating-the-code runs. Also most of the world's code isn't JS.
- **"Why not an LLM?"** Determinism, no API key, no cost, sub-second, CI-safe, and the output is a stable rule id you can suppress or remap — not a vibe. LLM-based linters catch paraphrases better; that's a real tradeoff, stated in the comparison doc.
- **"FP rate?"** No production-rate claim exists — the bench cohort is regression evidence, not a production measurement. This is said in the README and COMPETITIVE.md; repeat it honestly if asked.
- **"Who uses it?"** Nobody I know of. It's a solo project, MIT, zero users as far as I can tell. Do not dodge this question.
