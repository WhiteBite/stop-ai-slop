---
name: stop-ai-slop-elephant-goldfish-review
description: Fresh-context 'Goldfish' review protocol, Grill-Me questions and compressed handoff for long or multi-file agent sessions.
---

# Companion Skill: Elephant-Goldfish Fresh-Context Review & Grill-Me

Use this module when a change spans multiple files, introduces non-trivial invariants, or follows a long session vulnerable to context rot.

## Phase A — Grill-Me (Before Writing Code)

Ask focused architectural questions before touching files whenever requirements have hidden degrees of freedom:
1. What observable invariant defines "done", and what command verifies it?
2. Which existing boundary or caller can silently break if this contract changes?
3. What is the failure mode under empty input, timeout, partial write, or adversarial input?
4. What is explicitly out of scope for this change?

Pin the answers as short `IRON RULE` lines at the top of your working note so they survive long sessions.

## Phase B — Goldfish Zero-Context Review (After Implementation)

The author agent ("Elephant") carries conversation bias and blind spots. Spawn or switch to a **fresh-context reviewer ("Goldfish")** with ONLY:
- the git diff (`git diff main...HEAD`)
- the `IRON RULE` specification
- the target files and test command output

Do NOT pass the chat history or author rationalizations to the Goldfish reviewer.

### Rebuttal Scoring (1–5)

For every candidate finding raised by the Goldfish reviewer, require an explicit severity score backed by code location and reproduction path:

| Score | Meaning | Action |
| --- | --- | --- |
| **5** | Confirmed bug, security hole, data loss, or broken invariant | Must fix before shipping |
| **4** | Real edge-case failure, silent error swallow, or contract drift | Fix unless explicitly waived by user |
| **3** | Maintainability hazard, clone, or brittle coupling | Fix in this pass if local; otherwise log |
| **2** | Minor style/naming suggestion with low impact | Optional |
| **1** | False positive after reading surrounding code | Dismiss with concrete file:line evidence |

## Phase C — Compressed Handoff

When transferring work to another session or sub-agent, emit a compact handoff under 25 lines:
- **Goal & Iron Rules**: 3–5 bullet constraints
- **Verified State**: exact commit SHA + `--verify --cmd` receipt command and exit code
- **Open Risks**: unverified branches or pending items
- **Next Command**: single exact command to resume
