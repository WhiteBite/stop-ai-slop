---
name: stop-ai-slop-design-brief
description: Product/design brief separation and the three-tier --ui gate workflow (snapshot, floor/reflex/wiring checks, CDP render audit).
---

# Companion Skill: Product & Design Brief Separation

Use this module before creating or redesigning user-facing screens to prevent generic AI templates and lost wiring.

## Separate Meaning From Visual Tokens

Keep two distinct files in UI repositories:
- **Product brief** (`PRODUCT.md`): user jobs, navigation flows, required form fields, domain terminology, and real data examples.
- **Design tokens** (`DESIGN.md` + CSS custom properties / theme config): approved palette, contrast pairs, typography scale, spacing rhythm, radii, motion curves, and explicit brand waivers.

Never mix generic marketing filler into either file.

## Three-Tier Gate Workflow (`--ui`)

1. **Snapshot before redesign:** run `stop-ai-slop --ui --before ui-before.json <ui-dir>` so links, inputs, buttons, headings, and event handlers are locked.
2. **Avoid one-shot redesigns on key screens:** establish layout structure and typography tokens first, then refine interactive states.
3. **Verify Floor, Reflex, and Wiring after edits:**
   - Run `stop-ai-slop --ui --kept ui-before.json <ui-dir>`.
   - **Floor errors** (`ui/wcag-contrast`, `ui/motion-perf`, `ui/a11y-basics`, `ui/placeholder-asset`, `ui/wiring-lost`) must reach zero and cannot be bypassed via `reflex-override`.
   - **Reflex warnings** (`ui/ai-visual-tells`, `ui/copy-slop`, `ui/boolean-prop-hell`) must either use project tokens or carry an explicit brand token in `DESIGN.md` / `uiAllowTokens` or a justified `/* reflex-override: <rule> — <reason> */`.
   - **Token drift** (`ui/token-hardcoded`, `ui/token-undeclared`, `ui/token-broken-ref`, `ui/token-scale-drift`) fires only when the project declares a theme; fix literals and `var(--…)` references through the declared tokens or waive via `slop-allow`.
   - **Taste advisories** (`ui/vague-cta`, `ui/exclamation-density`, `ui/filler-words`, `ui/testimonial-template`, `ui/generic-imagery`, `ui/emoji-heading`) never fail the gate; treat them as copy/brand-review prompts rather than hard defects.
   - When a live dev server and Chrome CDP are available, run `--ui --render <url>` to verify 375px and 1280px overflow and heading balance. The CDP endpoint and page must be trusted: render can access the network and is not a sandbox. The bounded checks sample simple text/opaque contrast and plain headings; a clean result is not an accessibility certification. Load completion does not guarantee post-load UI stability.
