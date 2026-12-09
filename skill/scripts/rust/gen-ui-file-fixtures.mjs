#!/usr/bin/env node
import { fileURLToPath } from "node:url"
import { checkUiFile } from "../src/layers/ui/checks.mjs"
import { fingerprint } from "../src/baseline.mjs"
import { runGenerator } from "../lib/run-generator.mjs"

const target = fileURLToPath(new URL("../../../tests/oracle/v2-ui-file.tsv", import.meta.url))
const hex = (s) => Buffer.from(s, "utf8").toString("hex") || "-"
const paths = ["app.css", "src/site.css", "src/page.html", "src/App.tsx", "icon.svg", "README.md"]
const samples = [
  ".muted { color: #999999; background-color: #ffffff; transition: all 200ms ease; }",
  "body { font-size: 10px; }\nbutton { width: 20px; height: 20px; }",
  ".x { color: #767676; background: white; font-size: 24px; }",
  ".x { color: rgba(0,0,0,.4); background-color: #fff; }",
  "@media (min-width: 300px) {\n body { color: #777; background: #fff; }\n}",
  "<style>\nbody { color: #999; background: white; }\n</style>",
  '<html><img src="/a.png"></html>', '<html lang="en"><img alt="" src="/a.png"></html>',
  '<img\n src="/a.png"\n alt="clean">', '<img aria-hidden="true" src="/a.png">', '<img {...props}>',
  '<div style="color: #999; background: #fff">text</div>',
  '<div style={{color: "#999", backgroundColor: "#fff"}}>text</div>',
  '<div class="bg-clip-text text-transparent">Hero</div>',
  '<div class="from-purple-500 to-pink-500">Hero</div>',
  '<div class="border-l-4 rounded">Hero</div>',
  '<span class="icon">🚀</span>',
  "a { border-radius: 45px; }", ".badge { border-radius: 45px; }",
  ".x { transition: width 0.2s; }", ".x { will-change: all; }", ".x { outline: none; }", ".x:focus-visible { outline: auto; }\n.x { outline: none; }",
  '<p>Oops! Something went wrong</p>', '<span>LIVE 09:41</span>', '<h1>Unlock the power of your workflow</h1>',
  '<i>99.9%</i>\n<i>10x faster</i>', '<img src="https://picsum.photos/200">', 'lorem ipsum',
  "interface ButtonProps { isOpen: boolean; hasText: boolean; showIcon: boolean; canEdit: boolean; disabled: boolean }",
  "type ButtonProps = { a: boolean; b: boolean; c: boolean; d: boolean; e: boolean }",
  "/* reflex-override: ui/ai-visual-tells -- approved brand */\n<div class=\"bg-clip-text text-transparent\">x</div>",
  "<!-- stop-ai-slop-ignore-file ui/a11y-basics -->\n<html><img></html>",
  "<!-- slop-allow: ui/placeholder-asset -->\n<img src=\"\">",
  ':root { --text-color: #999; --bg-color: white; }\n.x { color: var(--text-color); background: var(--bg-color); }',
  "safe text", "", "😀 text\n<img>",
  "<!doctype html>\n<html lang=\"en\"><head><title>t</title></head><body><p>hi</p></body></html>",
  '<html lang="en"><head><meta name="viewport" content="width=device-width, user-scalable=no"></head><body>x</body></html>',
  '<html lang="en"><head><meta name="viewport" content="width=device-width, maximum-scale=1.0"></head><body>x</body></html>',
  '<html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>x</body></html>',
  '<div class="card"><p>fragment without html tag</p></div>',
  '<a href="#">dead</a>', '<a href="/pricing">ok</a>', '<a href="javascript:void(0)">js</a>', '<a href="#section">anchor</a>',
  '<input type="text" placeholder="Email">',
  '<label for="e">Email</label><input id="e" type="email" placeholder="you@x.com">',
  '<input placeholder="Search" aria-label="Search">',
  '<label>Name <input placeholder="n"></label>',
  '<input type="hidden" placeholder="x">',
  '<p>John Doe</p>', '<p>TODO: wire the form</p>', '<!-- TODO: hidden --><p>ok</p>',
  '<img src="https://dummyimage.com/300x200">', '<img src="https://placehold.it/200">',
  '.card { color: #ff0000; background: #00ff00; padding: 13px; margin: 7px; gap: 22px; border-radius: 3px; outline-color: var(--color-missing); }',
  '.card { color: var(--color-primary); padding: var(--space-md); }',
  '<div class="p-4 bg-brand-500 text-[#123456]">x</div>',
  '<div class="p-4" style="color: #3b82f6">x</div>',
  '<div style="color: var(--color-missing)">x</div>',
  '<div class="p-4" style={{ color: "#ff0000", padding: 13, marginTop: "7px" }}>x</div>',
  '<div className={"p-4 bg-brand-500"}>x</div>',
  '<div className={`p-4`}>x</div>',
  '<div class="text-brand-500 p-4">clean</div>',
  '<div style="color: #3b82f6">palette</div>',
  '<div style="color: #ff0000">x</div>',
  '<div style="padding: 13px">x</div>',
  '<div style="color: #3b82f6; padding: 16px">x</div>',
  '{"color": {"brand": "#ff0000"}}',
  'module.exports = { theme: { colors: { brand: "#ff0000" } } }',
  '<a href="/x">Learn more</a>',
  '<button>\n  Get started\n</button>',
  '<a href="/pricing">Learn more about pricing</a>',
  '<a href="/x">Подробнее</a>',
  '<p>Hello!</p><p>World!</p>',
  '<p>Hello!</p><p>World.</p>',
  '<script>if (a != b) go()</script><p>Hello!</p>',
  '<p>Simply add your API key.</p>',
  '<p>просто нажмите кнопку</p>',
  '<p>Use just enough bandwidth.</p>',
  '<blockquote>This product changed my life</blockquote>',
  '<blockquote>Этот продукт изменил мою жизнь</blockquote>',
  '<blockquote>Retry volume fell by 42%. — Ada</blockquote>',
  '<img src="https://images.unsplash.com/photo-1" alt="x">',
  '<img src="https://images.pexels.com/photos/1/x.jpeg" alt="x">',
  '<img src="https://images.unsplash.com.evil/photo-1" alt="x">',
  '<!-- stock example https://images.unsplash.com/x --><p>ok</p>',
  '<h1>Launch 🚀</h1>',
  '<p>Launch 🚀</p>',
  '<h2><span>Release</span> notes ✨</h2>',
  '<html\n  dir="ltr">\n<body>x</body></html>',
  'const s = "<img src=/x.png>"\nexport const c = 1',
  'const t = `<input placeholder="x">`\nexport const c = 1',
  '<!-- use placehold.co for images -->\n<div>x</div>',
  '<!-- <a href="#">x</a> -->\n<p>ok</p>',
]
const themeTokens = new Map([
  ["color.primary", { value: "#3b82f6", type: "color", group: "color", source: "tokens.json", kind: "dtcg" }],
  ["color.surface", { value: "#ffffff", type: "color", group: "color", source: "tokens.json", kind: "dtcg" }],
  ["color.muted", { value: "#64748b", type: "color", group: "color", source: "tokens.json", kind: "dtcg" }],
  ["space.sm", { value: "8px", type: "dimension", group: "space", source: "tokens.json", kind: "dtcg" }],
  ["space.md", { value: "16px", type: "dimension", group: "space", source: "tokens.json", kind: "dtcg" }],
  ["space.lg", { value: "24px", type: "dimension", group: "space", source: "tokens.json", kind: "dtcg" }],
  ["space.xl", { value: "32px", type: "dimension", group: "space", source: "tokens.json", kind: "dtcg" }],
  ["tailwind.spacing.4", { value: "16px", type: "dimension", group: "tailwind", source: "tailwind.config.js", kind: "tailwind" }],
])
const projects = [null, { cssVars: new Map([["--text-color", "#999"], ["--bg-color", "white"], ["--radius-card", "8px"]]), allowTokens: new Set(), sources: ["tokens.css"], designMd: null },
  { cssVars: new Map(), allowTokens: new Set(["purple", "gradient-text"]), sources: ["DESIGN.md"], designMd: "DESIGN.md" },
  { cssVars: new Map([["--color-primary", "#3b82f6"], ["--color-surface", "#ffffff"], ["--space-md", "16px"], ["--space-lg", "24px"]]), allowTokens: new Set(), sources: ["tokens.json", "tailwind.config.js", "app.css"], designMd: null, tokens: themeTokens }]
const rows = ["# path(hex)\ttext(hex)\tproject\tline~rule~severity~reason(hex)~fix(hex)~fingerprint"]
for (const path of paths) for (const text of samples) for (let project = 0; project < projects.length; project++) {
  const findings = checkUiFile(path, text, { projectCtx: projects[project] })
  const result = findings.map((f) => [f.lineNo, f.rule, f.severity, hex(f.reason ?? ""), hex(f.fixHint ?? ""), fingerprint(f)].join("~")).join(";") || "-"
  rows.push([hex(path), hex(text), project, result].join("\t"))
}
const content = rows.join("\n") + "\n"
runGenerator({ name: "gen-ui-file-fixtures", target, content })
