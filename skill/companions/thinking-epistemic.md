---
name: stop-ai-slop-thinking-epistemic
description: Epistemic discipline for agents: verdict-first answers, calibrated confidence, receipt-backed claims via --verify, falsification chain of thought.
---

# Companion Skill: Epistemic Discipline & Structured Thinking

Use this module for architecture decisions, debugging root causes, and answering leading technical questions.

## Core Habits

- **Verdict first.** State the conclusion, risk level, or failing root cause in the first two lines, followed by supporting file paths and command output.
- **Calibrated confidence.** Separate verified facts (file read, command executed) from hypotheses (not yet executed). Never present a guess as a verified result.
- **Zero reflexive flattery.** Drop openers like "You're absolutely right" or "Great catch". Verify the user's premise directly; agree only with concrete evidence.
- **Receipts, not vibes.** Before claiming tests pass or a bug is fixed, run `stop-ai-slop --verify --cmd "<command>"` after the last edit.

## Falsification Chain of Thought

Before accepting your own proposed fix:
1. **Steelman the opposing view:** why might the current code be written this way on purpose?
2. **Inversion / Premortem:** assume this patch causes an outage or regression tomorrow — what is the most likely mechanism?
3. **Red-team evasion:** how could an edge case, empty input, concurrency race, or malformed payload break the new check?
4. **First principles check:** are we patching a symptom at the surface instead of fixing the underlying invariant?
