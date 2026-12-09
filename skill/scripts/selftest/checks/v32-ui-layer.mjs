import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { contrastRatio, parseColor } from "../../src/layers/ui/wcag.mjs"
import { checkUi, checkUiFile } from "../../src/layers/ui/checks.mjs"
import { loadProjectDesignContext } from "../../src/layers/ui/tokens.mjs"
import { compareUiSnapshots, captureUiSnapshot, loadUiSnapshot, writeUiSnapshot } from "../../src/layers/ui/snapshot.mjs"
import { evaluateRenderAudit, validateRenderUrl } from "../../src/layers/ui/render.mjs"
import { UI_RULES } from "../../src/layers/ui/rules.mjs"

export default function run(ctx) {
  const { check, selfPath } = ctx

  {
    const bw = contrastRatio(parseColor("#000000"), parseColor("#ffffff"))
    check("ui/wcag black-on-white = 21", Math.abs(bw - 21) < 0.01, `got ${bw}`)
    const passAA = contrastRatio(parseColor("#767676"), parseColor("#ffffff"))
    const failAA = contrastRatio(parseColor("#777777"), parseColor("#ffffff"))
    check("ui/wcag #767676 on #fff >= 4.5", passAA >= 4.5, `got ${passAA}`)
    check("ui/wcag #777777 on #fff < 4.5", failAA < 4.5, `got ${failAA}`)
    const passLarge = contrastRatio(parseColor("#949494"), parseColor("#ffffff"))
    const failLarge = contrastRatio(parseColor("#969696"), parseColor("#ffffff"))
    check("ui/wcag #949494 on #fff >= 3.0", passLarge >= 3.0, `got ${passLarge}`)
    check("ui/wcag #969696 on #fff < 3.0", failLarge < 3.0, `got ${failLarge}`)
    const alphaLow = contrastRatio(parseColor("rgba(0, 0, 0, 0.4)"), parseColor("#ffffff"))
    check("ui/wcag rgba alpha composite < 4.5", alphaLow !== null && alphaLow < 4.5, `got ${alphaLow}`)
    const hslBlack = parseColor("hsl(0, 0%, 0%)")
    check("ui/wcag hsl(0,0%,0%) parses", hslBlack !== null && hslBlack.r === 0 && hslBlack.g === 0 && hslBlack.b === 0)
  }

  {
    const css = [
      ":root { --bad-ink: #777777; --ok-ink: #767676; --bg: #ffffff; }",
      ".fail-normal { color: var(--bad-ink); background-color: var(--bg); font-size: 16px; }",
      ".pass-normal { color: var(--ok-ink); background-color: var(--bg); font-size: 16px; }",
      ".pass-large { color: #949494; background-color: #ffffff; font-size: 24px; }",
      ".fail-large { color: #969696; background-color: #ffffff; font-size: 24px; }",
      ".pass-bold-large { color: #949494; background-color: #ffffff; font-size: 19px; font-weight: 700; }",
      "@media (max-width: 640px) { .mobile-bad { color: #999999; background-color: #ffffff; } }",
    ].join("\n")
    const hits = checkUiFile("app.css", css).filter((f) => f.rule === "ui/wcag-contrast")
    check("ui/wcag CSS fires on fail-normal, fail-large, and @media", hits.length === 3, JSON.stringify(hits.map((h) => [h.lineNo, h.reason])))
  }

  {
    const badCss = [
      "/* reflex-override: ui/wcag-contrast — attempt to bypass Floor */",
      "body { font-size: 9px; }",
      "button { width: 28px; height: 28px; outline: none; transition: all 200ms ease; }",
      ".box { transition: width 150ms ease; color: #999999; background-color: #ffffff; }",
    ].join("\n")
    const hits = checkUiFile("bad.css", badCss)
    check("ui/motion-perf flags transition:all and layout prop", hits.filter((f) => f.rule === "ui/motion-perf").length === 2)
    check("ui/a11y-basics flags tiny body font, tiny button, outline:none", hits.filter((f) => f.rule === "ui/a11y-basics").length === 3)
    check("ui Floor rule cannot be bypassed by reflex-override", hits.some((f) => f.rule === "ui/wcag-contrast"))

    const goodCss = [
      "body { font-size: 16px; }",
      "button { width: 48px; height: 48px; outline: none; transition: transform 150ms ease, opacity 150ms ease; }",
      "button:focus-visible { box-shadow: 0 0 0 2px #111; }",
    ].join("\n")
    check("ui clean CSS has 0 findings", checkUiFile("good.css", goodCss).length === 0)

    const badHtml = [
      "<html>",
      "<body>",
      '  <img\n    src="https://picsum.photos/400/300"\n  >',
      "  <p>Lorem ipsum dolor sit amet</p>",
      '  <img src="" alt="empty">',
      "</body>",
      "</html>",
    ].join("\n")
    const htmlHits = checkUiFile("page.html", badHtml)
    check("ui/a11y-basics flags missing html lang and multiline img alt", htmlHits.filter((f) => f.rule === "ui/a11y-basics").length === 2)
    check("ui/placeholder-asset flags picsum, lorem, empty src", htmlHits.filter((f) => f.rule === "ui/placeholder-asset").length === 3)

    const goodJsx = 'export const Pic = (props) => <img {...props} />;\nexport const Dec = () => <img src="/a.png" alt="" />;'
    check("ui/a11y-basics allows JSX spread and decorative alt=''", checkUiFile("Pic.tsx", goodJsx).length === 0)
  }

  {
    const tells = [
      '<h1 class="bg-clip-text text-transparent">Hero</h1>',
      '<section class="bg-gradient-to-r from-purple-600 to-indigo-600">Box</section>',
      '<div class="border-l-4 rounded p-4">Card</div>',
      '<span class="icon">🚀</span>',
      '<p>Oops! Something went wrong</p>',
      '<span>LIVE 09:41</span>',
      '<p>Supercharge your workflow with 99.9% uptime and 10x faster builds</p>',
    ].join("\n")
    const hits = checkUiFile("Hero.tsx", tells)
    check("ui/ai-visual-tells catches gradient, purple wash, stripe, emoji icon", hits.filter((f) => f.rule === "ui/ai-visual-tells").length === 4)
    check("ui/copy-slop catches Oops!, LIVE 09:41, benefit-speak", hits.filter((f) => f.rule === "ui/copy-slop").length >= 3)

    const overridden = "/* reflex-override: ui/ai-visual-tells — intentional brand gradient */\n" + tells
    check("ui reflex-override suppresses ui/ai-visual-tells only", checkUiFile("Brand.tsx", overridden).filter((f) => f.rule === "ui/ai-visual-tells").length === 0)

    const inlineAllow = '<div data-slop-allow="ui/ai-visual-tells" class="bg-clip-text text-transparent">OK</div>'
    check("ui data-slop-allow suppresses single line", checkUiFile("Ok.tsx", inlineAllow).length === 0)

    const boolHell = [
      "interface ModalProps {",
      "  isOpen: boolean;",
      "  hasHeader?: boolean;",
      "  showClose?: boolean;",
      "  canDismiss?: boolean;",
      "  withBackdrop?: boolean;",
      "}",
    ].join("\n")
    check("ui/boolean-prop-hell catches >= 5 boolean props", checkUiFile("Modal.tsx", boolHell).some((f) => f.rule === "ui/boolean-prop-hell"))

    const boolOk = "interface BtnProps { isLoading?: boolean; isDisabled?: boolean; label: string; }"
    check("ui/boolean-prop-hell allows < 5 boolean props", !checkUiFile("Btn.tsx", boolOk).some((f) => f.rule === "ui/boolean-prop-hell"))
  }

  const dir = mkdtempSync(join(tmpdir(), "slop-v32-ui-"))
  try {
    writeFileSync(join(dir, "DESIGN.md"), "# Brand\n## Palette\n| token | value |\n| accent | purple |\n")
    writeFileSync(join(dir, "tokens.css"), ":root { --brand-ink: #111111; --brand-surface: #ffffff; }\n")
    const ctxDesign = loadProjectDesignContext(dir)
    check("ui tokens discovers DESIGN.md and CSS vars", ctxDesign.designMd === "DESIGN.md" && ctxDesign.cssVars.has("--brand-ink"))
    check("ui tokens extracts brand purple waiver from DESIGN.md", ctxDesign.allowTokens.has("purple"))

    writeFileSync(
      join(dir, "card.css"),
      ".x { color: #888888; background-color: #ffffff; }\n.glow { box-shadow: 0 0 60px rgba(0,255,200,0.7); }\n",
    )
    writeFileSync(
      join(dir, "page.html"),
      [
        '<html lang="en"><body>',
        "<h1>Billing</h1>",
        '<a href="/pricing">Pricing</a>',
        '<form><input name="email" type="email"><button onclick="save()">Save</button></form>',
        '<div class="from-purple-600 to-indigo-600">Brand banner</div>',
        "</body></html>",
      ].join("\n"),
    )
    const dirFindings = checkUi(["."], dir)
    const contrastHit = dirFindings.find((f) => f.rule === "ui/wcag-contrast")
    check("ui project-aware FIX references DESIGN.md and CSS vars", contrastHit !== undefined && String(contrastHit.fixHint).includes("--brand-ink"), contrastHit?.fixHint)
    check("ui brand waiver from DESIGN.md allows purple wash in page.html", !dirFindings.some((f) => f.rel === "page.html" && f.rule === "ui/ai-visual-tells"))

    // Content & Wiring Lock (--before -> redesign -> --kept)
    const snapPath = join(dir, "before.json")
    const snapBefore = captureUiSnapshot([join(dir, "page.html")], dir)
    writeUiSnapshot(snapPath, snapBefore)
    const loadedSnap = loadUiSnapshot(snapPath)
    check("ui snapshot round-trips cleanly", (loadedSnap.files["page.html"]?.links ?? []).includes("/pricing"))
    check("ui snapshot diff clean when unchanged", compareUiSnapshots(loadedSnap, captureUiSnapshot([join(dir, "page.html")], dir)).length === 0)

    writeFileSync(join(dir, "page.html"), '<html lang="en"><body><h1>Billing</h1><p>Redesign dropped link and form</p></body></html>')
    const lost = compareUiSnapshots(loadedSnap, captureUiSnapshot([join(dir, "page.html")], dir))
    check("ui/wiring-lost flags dropped link, form field, button, handler", lost.length >= 3 && lost.every((f) => f.rule === "ui/wiring-lost"), JSON.stringify(lost.map((l) => l.reason)))

    // CLI smoke: --ui, --before, --kept, --format agent --terse, --explain
    const beforeCli = spawnSync(process.execPath, [selfPath, "--ui", "--before", "cli-snap.json", "page.html"], { cwd: dir, encoding: "utf8" })
    check("CLI --ui --before exits 0", beforeCli.status === 0, beforeCli.stderr)
    const keptCli = spawnSync(process.execPath, [selfPath, "--ui", "--kept", "before.json", "page.html"], { cwd: dir, encoding: "utf8" })
    check("CLI --ui --kept exits 1 on wiring-lost", keptCli.status === 1 && keptCli.stdout.includes("ui/wiring-lost"), keptCli.stdout + keptCli.stderr)
    const uiCli = spawnSync(process.execPath, [selfPath, "--ui", "--format", "agent", "--terse", "card.css"], { cwd: dir, encoding: "utf8" })
    check("CLI --ui detects Floor error and prints terse agent output", uiCli.status === 1 && uiCli.stdout.includes("ui/wcag-contrast"), uiCli.stdout + uiCli.stderr)
    const expCli = spawnSync(process.execPath, [selfPath, "--explain", "ui/wcag-contrast", "--lang", "en"], { cwd: dir, encoding: "utf8" })
    check("CLI --explain ui/wcag-contrast works", expCli.status === 0 && expCli.stdout.includes("WCAG"), expCli.stdout + expCli.stderr)

    const renderFindings = evaluateRenderAudit("http://localhost:3000", [
      {
        width: 375,
        height: 900,
        scrollWidth: 430,
        clientWidth: 375,
        headings: [{ text: "Build faster shipping tools today", lineCount: 2, lastLineWords: 1 }],
        smallTargets: [{ tag: "button", width: 28, height: 28 }],
        contrastSamples: [{ selector: "p.muted", color: "rgb(150, 150, 150)", backgroundColor: "rgb(255, 255, 255)", fontSize: 14, fontWeight: 400 }],
        brokenMedia: [{ tag: "img", src: "https://x.test/a.png" }],
        iconOnly: [{ tag: "button", selector: "button.icon" }],
        headingLevels: [1, 3],
      },
    ])
    check("ui/render-craft catches horizontal overflow + Gate F26 widow", renderFindings.filter((f) => f.rule === "ui/render-craft").length === 2)
    check("ui render audit catches small target and computed contrast", renderFindings.some((f) => f.rule === "ui/a11y-basics") && renderFindings.some((f) => f.rule === "ui/wcag-contrast"))
    check("ui/broken-media, icon-only-no-name, heading-order fire on probe data", renderFindings.some((f) => f.rule === "ui/broken-media" && f.severity === "error") && renderFindings.some((f) => f.rule === "ui/icon-only-no-name" && f.severity === "error") && renderFindings.some((f) => f.rule === "ui/heading-order" && f.severity === "warning"))

    let schemeRejected = false
    try {
      validateRenderUrl("file:///etc/passwd")
    } catch {
      schemeRejected = true
    }
    check("ui render rejects non-http(s) URL", schemeRejected)

    // Craft-floor expansion: viewport, dead links, placeholder labels/assets
    const craftPos = [
      "<!doctype html>\n<html lang=\"en\"><head><title>t</title></head><body><p>hi</p></body></html>",
      '<html lang="en"><head><meta name="viewport" content="width=device-width, user-scalable=no"></head><body>x</body></html>',
      '<html lang="en"><head><meta name="viewport" content="width=device-width, maximum-scale=1"></head><body>x</body></html>',
      '<html lang="en"><body><a href="#">x</a><a href="javascript:void(0)">y</a></body></html>',
      '<html lang="en"><body><input type="text" placeholder="Email"></body></html>',
      '<html lang="en"><body><p>John Doe</p><p>TODO: wire copy</p><img src="https://dummyimage.com/1"></body></html>',
    ]
    check("ui/viewport-meta fires on missing viewport and zoom suppression", craftPos.slice(0, 3).every((t) => checkUiFile("p.html", t).some((f) => f.rule === "ui/viewport-meta" && f.severity === "error")))
    check("ui/dead-link warns on # and javascript:void(0)", craftPos[3] && checkUiFile("p.html", craftPos[3]).filter((f) => f.rule === "ui/dead-link" && f.severity === "warning").length === 2)
    check("ui/placeholder-as-label errors on bare placeholder input", checkUiFile("p.html", craftPos[4]).some((f) => f.rule === "ui/placeholder-as-label" && f.severity === "error"))
    check("ui/placeholder-asset warns on Doe/TODO and errors on dummyimage", (() => { const h = checkUiFile("p.html", craftPos[5]); return h.filter((f) => f.rule === "ui/placeholder-asset" && f.severity === "warning").length === 2 && h.some((f) => f.rule === "ui/placeholder-asset" && f.severity === "error") })())

    const craftNeg = [
      '<html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><a href="/pricing">ok</a><a href="#sec">s</a></body></html>',
      '<html lang="en"><head><meta name="viewport" content="width=device-width"></head><body><label for="e">Email</label><input id="e" placeholder="you@x.com"><input placeholder="q" aria-label="Search"><label>N <input placeholder="n"></label></body></html>',
      '<div class="card"><p>fragment: no viewport needed</p></div>',
      '<html lang="en"><head><meta name="viewport" content="width=device-width"></head><body><!-- TODO: hidden --><p>John Doerflinger</p><p>Jane Smith</p></body></html>',
    ]
    check("ui craft-floor negatives stay silent", craftNeg.every((t) => !checkUiFile("n.html", t).some((f) => ["ui/viewport-meta", "ui/dead-link", "ui/placeholder-as-label"].includes(f.rule) || (f.rule === "ui/placeholder-asset" && f.severity === "warning"))))

    const taste = [
      '<a href="/docs">Learn more</a>',
      '<p>Deploy finished!</p><p>Share it now!</p>',
      '<p>Simply add your API key.</p>',
      '<blockquote>This product changed my life</blockquote>',
      '<img src="https://images.unsplash.com/photo-1" alt="hero">',
      '<h1>Launch 🚀</h1>',
    ]
    const tasteRules = ["ui/vague-cta", "ui/exclamation-density", "ui/filler-words", "ui/testimonial-template", "ui/generic-imagery", "ui/emoji-heading"]
    check("ui taste rules fire as advisory", taste.every((t, i) => checkUiFile("taste.html", t).some((f) => f.rule === tasteRules[i] && f.severity === "advisory")))
    const tasteNeg = [
      '<a href="/pricing">Learn more about pricing</a>',
      '<p>Deployment finished!</p><p>Share the release notes.</p>',
      '<p>Use just enough bandwidth for the stream.</p>',
      '<blockquote>After migrating, retry volume fell by 42%. — Ada, Platform Lead</blockquote>',
      '<!-- stock example https://images.unsplash.com/x --><img src="/assets/hero.png" alt="hero">',
      '<p>Launch 🚀</p><h1>Release notes</h1>',
    ]
    check("ui taste negatives stay silent", tasteNeg.every((t, i) => !checkUiFile("taste-clean.html", t).some((f) => f.rule === tasteRules[i])))
    check("ui rules table has 25 rules across floor/reflex/finish/taste", UI_RULES.length === 25)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
