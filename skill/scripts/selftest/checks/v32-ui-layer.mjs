import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { contrastRatio, parseColor } from "../../src/layers/ui/wcag.mjs"
import { checkUi, checkUiFile } from "../../src/layers/ui/checks.mjs"
import { makeRouteIndex } from "../../src/layers/ui/routes.mjs"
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

    const goodJsx = 'export const Pic = (props) => <img {...props} />;\nexport const Dec = () => <img src="/a.png" alt="" width="24" height="24" />;'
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

    const layoutCases = [
      ['<div className="rounded-xl shadow bg-white p-4"><div className="rounded-lg border bg-white p-2">x</div></div>', "card-in-card"],
      ['<span className="text-xs uppercase tracking-widest">Features</span><h1>Hello</h1>', "eyebrow/kicker"],
      ['<div className="rounded-xl bg-indigo-100 p-3"><svg></svg></div>', "tinted rounded tile"],
      ['<span className="italic font-serif">crafted</span>', "italic serif"],
      ['<h1 className="text-6xl tracking-tighter">Big</h1>', "negative tracking"],
      ['<h1 className="text-9xl">Huge</h1>', "oversized display H1"],
      ['<section><span>01</span><h2>Feature</h2></section>', "numbered section"],
    ]
    check("ui/ai-layout-tells catches seven layout clichés", layoutCases.every(([src, needle]) => checkUiFile("Layout.tsx", src).some((f) => f.rule === "ui/ai-layout-tells" && f.reason.includes(needle))))
    const layoutNeg = [
      '<div className="rounded-xl shadow bg-white p-4"><p>plain content</p></div>',
      '<h1 className="text-4xl tracking-normal">Readable</h1>',
      '<blockquote className="italic font-serif">editorial quote</blockquote>',
    ]
    check("ui/ai-layout-tells negatives stay silent", layoutNeg.every((src) => !checkUiFile("LayoutClean.tsx", src).some((f) => f.rule === "ui/ai-layout-tells")))

    const interactionCases = [
      ['<div onClick={open}>Open</div>', "ui/noninteractive-click", "error"],
      ['<div role="button" tabIndex={0} onClick={open}>Open</div>', "ui/missing-keyboard-handler", "error"],
      ['<a href="/x"><button type="button">Open</button></a>', "ui/nested-interactive", "error"],
      ['<input onPaste={(e)=>e.preventDefault()} />', "ui/paste-blocked", "error"],
      ['<form><input name="email" type="text" /></form>', "ui/form-contract", "warning"],
      ['<form><input type="text" /></form>', "ui/input-no-name", "advisory"],
      ['<input autoFocus />', "ui/autofocus-steal", "advisory"],
      ['<img src="/hero.png" alt="Hero" />', "ui/img-no-dimensions", "warning"],
    ]
    check("ui interaction/form/image rules fire with expected severities", interactionCases.every(([src, rule, severity]) => checkUiFile("Interactive.tsx", src).some((f) => f.rule === rule && f.severity === severity)))
    const interactionNeg = [
      ['<button type="button" onClick={open}>Open</button>', "ui/noninteractive-click"],
      ['<div role="button" tabIndex={0} onClick={open} onKeyDown={onKey}>Open</div>', "ui/missing-keyboard-handler"],
      ['<div><a href="/x">Open</a><button type="button">Save</button></div>', "ui/nested-interactive"],
      ['<input onPaste={(e)=>console.log(e)} />', "ui/paste-blocked"],
      ['<form><input name="email" type="email" /></form>', "ui/form-contract"],
      ['<img src="/hero.png" alt="Hero" width="1200" height="630" />', "ui/img-no-dimensions"],
    ]
    check("ui interaction/form/image negatives stay silent", interactionNeg.every(([src, rule]) => !checkUiFile("InteractiveClean.tsx", src).some((f) => f.rule === rule)))
    const arrowHandler = '<div onClick={() => go()} role="button" tabIndex={0} onKeyDown={onKey}>Open</div>'
    check("ui JSX arrow handler does not truncate attributes", checkUiFile("Arrow.tsx", arrowHandler).length === 0)
    const arrowBad = '<div onClick={() => go()} role="button" tabIndex={0}>Open</div>'
    check("ui JSX arrow handler preserves missing keyboard detection", checkUiFile("ArrowBad.tsx", arrowBad).some((f) => f.rule === "ui/missing-keyboard-handler") && !checkUiFile("ArrowBad.tsx", arrowBad).some((f) => f.rule === "ui/noninteractive-click"))
    const tsxLinks = '<a href="/pricing">ok</a><a href="#">bad</a>'
    check("ui/dead-link does not blank normal TSX href values", checkUiFile("Links.tsx", tsxLinks).filter((f) => f.rule === "ui/dead-link").length === 1)
    check("ui markup inside JS strings stays invisible", checkUiFile("Strings.tsx", 'const s = "<img src=\\"/x.png\\">"; const t = "<form>"').length === 0)
    check("ui/nested-interactive catches Link wrapper", checkUiFile("NestedLink.tsx", '<Link to="/x"><button>Go</button></Link>').some((f) => f.rule === "ui/nested-interactive"))
    check("ui/input-no-name is scoped to actual form elements", !checkUiFile("FormScope.tsx", '<form><input name="q"/></form><input type="search">').some((f) => f.rule === "ui/input-no-name"))
    const pasteMulti = `<input onPaste={(e) => {
  e.preventDefault()
}} />`
    const pasteCross = '<input onPaste={track} onKeyDown={(e) => e.preventDefault()} />'
    check("ui/paste-blocked handles multiline handler but not other handlers", checkUiFile("Paste.tsx", pasteMulti).some((f) => f.rule === "ui/paste-blocked") && !checkUiFile("Paste.tsx", pasteCross).some((f) => f.rule === "ui/paste-blocked"))


    const twContrast = '<p className="text-gray-400 bg-white">muted</p>'
    const twGood = '<p className="text-gray-700 bg-white">muted</p>'
    const twVariant = '<p className="hover:text-gray-400 bg-white text-gray-700">muted</p>'
    check("ui/wcag-contrast catches low-contrast Tailwind utilities", checkUiFile("tw.tsx", twContrast).some((f) => f.rule === "ui/wcag-contrast" && f.reason.includes("text-gray-400 on bg-white")))
    check("ui/wcag-contrast allows sufficient Tailwind contrast and skips variants", !checkUiFile("tw-good.tsx", twGood).some((f) => f.rule === "ui/wcag-contrast") && !checkUiFile("tw-variant.tsx", twVariant).some((f) => f.rule === "ui/wcag-contrast"))

    const motionCases = [
      [".card { transition: opacity 800ms ease-out; }", "ui/motion-duration", "advisory"],
      [".card { transition: opacity 200ms ease-in; }", "ui/motion-ease", "advisory"],
      ["@keyframes fade { from { opacity: 0 } }\n.card { transition: opacity 200ms ease-out; animation: fade 1s; }", "ui/reduced-motion", "warning"],
    ]
    check("ui motion correctness rules fire", motionCases.every(([src, rule, severity]) => checkUiFile("motion.css", src).some((f) => f.rule === rule && f.severity === severity)))
    const motionNeg = [
      [".card { transition: opacity 180ms ease-out; }", "ui/motion-duration"],
      [".leave { transition: opacity 180ms ease-in; }", "ui/motion-ease"],
      ["@media (prefers-reduced-motion: reduce) { .card { animation: none; } }\n.card { transition: opacity 180ms ease-out; animation: fade 1s; }", "ui/reduced-motion"],
    ]
    check("ui motion correctness negatives stay silent", motionNeg.every(([src, rule]) => !checkUiFile("motion-clean.css", src).some((f) => f.rule === rule)))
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


    writeFileSync(join(dir, "tailwind.config.js"), "export default { theme: { extend: { colors: { brand: { muted: '#9ca3af', strong: '#374151' } } } } }")
    writeFileSync(join(dir, "tw.tsx"), '<p className="text-brand-muted bg-white">muted</p>')
    const twProjectHits = checkUi(["tw.tsx"], dir).filter((f) => f.rel === "tw.tsx" && f.rule === "ui/wcag-contrast")
    check("ui/wcag-contrast resolves project Tailwind color tokens", twProjectHits.length === 1 && twProjectHits[0].reason.includes("text-brand-muted on bg-white"), JSON.stringify(twProjectHits))

    mkdirSync(join(dir, "app", "pricing"), { recursive: true })
    writeFileSync(join(dir, "app", "pricing", "page.tsx"), "export default function Pricing() { return null }")
    writeFileSync(join(dir, "links.html"), '<html lang="en"><head><meta name="viewport" content="width=device-width"></head><body><a href="/pricing">ok</a><a href="/missing-route">missing</a></body></html>')
    const routeHits = checkUi(["."], dir).filter((f) => f.rel === "links.html" && f.rule === "ui/dead-link")
    check("ui/dead-link resolves framework routes and flags missing internal href", routeHits.length === 1 && routeHits[0].reason.includes("/missing-route"), JSON.stringify(routeHits.map((f) => f.reason)))

    const splatIndex = makeRouteIndex()
    splatIndex.addDeclared("/files/*")
    check("ui router splat matches empty and deep remainders", splatIndex.has("/files") && splatIndex.has("/files/a") && splatIndex.has("/files/a/b") && !splatIndex.has("/other"))
    const dynamicIndex = makeRouteIndex()
    dynamicIndex.addDeclared("/files/:id")
    check("ui router dynamic segment stays single-depth", dynamicIndex.has("/files/a") && !dynamicIndex.has("/files/a/b"))
    const remixIndex = makeRouteIndex()
    remixIndex.addFile("app/routes/files.$id.tsx")
    const remixSplatIndex = makeRouteIndex()
    remixSplatIndex.addFile("app/routes/files.$.tsx")
    check("ui Remix dynamic and splat routes keep distinct depth", remixIndex.has("/files/a") && !remixIndex.has("/files/a/b") && remixSplatIndex.has("/files/a/b"))
    const nextIndex = makeRouteIndex()
    check("ui Next internal pages do not become routes", nextIndex.addFile("pages/_app.tsx") === null && nextIndex.size() === 0)

    writeFileSync(join(dir, "routes.tsx"), '<Route path="/files/*" element={<Files/>}/><a href="/files/a/b">deep</a><a href="/definitely-missing">missing</a>')
    const wildcardHits = checkUi(["routes.tsx"], dir).filter((f) => f.rel === "routes.tsx" && f.rule === "ui/dead-link")
    check("ui router splat survives same-line JSX strings", wildcardHits.length === 1 && wildcardHits[0].reason.includes("/definitely-missing"), JSON.stringify(wildcardHits.map((f) => f.reason)))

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
    check("ui rules table has 46 rules across floor/reflex/finish/taste", UI_RULES.length === 46)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
