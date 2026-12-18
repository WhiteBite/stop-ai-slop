import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { loadProjectDesignContext } from "../../src/layers/ui/tokens.mjs"
import { checkUi } from "../../src/layers/ui/checks.mjs"

export default function run(ctx) {
  const { check } = ctx
  const dir = mkdtempSync(join(tmpdir(), "slop-ui-tokens-"))
  try {
    writeFileSync(join(dir, "DESIGN.md"), "# Guide\nDo not use purple in this product.\nNever use violet gradients.\n")
    let c = loadProjectDesignContext(dir)
    check("ui-tokens prose 'do not use purple' creates no waiver", !c.allowTokens.has("purple") && !c.allowTokens.has("violet"))
    check("ui-tokens negated prose records no design-md color token", ![...c.tokens.values()].some((t) => t.value === "purple"))

    writeFileSync(join(dir, "DESIGN.md"), "# Brand\n## Palette\n| token | value |\n| accent | purple |\n| ink | #111111 |\n")
    c = loadProjectDesignContext(dir)
    check("ui-tokens palette table waives declared color", c.allowTokens.has("purple"))
    const accent = c.tokens.get("accent")
    check("ui-tokens records design-md provenance", accent?.kind === "design-md" && accent?.source === "DESIGN.md" && accent?.group === "palette")

    writeFileSync(join(dir, "DESIGN.md"), "# Notes\nOur brand palette uses purple accents everywhere.\n")
    c = loadProjectDesignContext(dir)
    check("ui-tokens prose palette mention creates no waiver", !c.allowTokens.has("purple"))

    rmSync(join(dir, "DESIGN.md"))
    writeFileSync(
      join(dir, "tokens.json"),
      JSON.stringify({ color: { brand: { $value: "#ffffff", $type: "color" }, alias: { $value: "{color.brand}" }, deep: { $value: "{color.alias}" } } }),
    )
    c = loadProjectDesignContext(dir)
    check("ui-tokens DTCG alias resolves transitively", c.tokens.get("color.alias")?.value === "#ffffff" && c.tokens.get("color.deep")?.value === "#ffffff")
    check("ui-tokens DTCG keeps $type", c.tokens.get("color.brand")?.type === "color")

    rmSync(join(dir, "tokens.json"))
    writeFileSync(
      join(dir, "tailwind.config.js"),
      'module.exports = { theme: { extend: { colors: { primary: "#ff0000", brand: { 50: "#eeeeee", 900: "#111111" } }, fontSize: { "2xl": "1.5rem" } } } }',
    )
    c = loadProjectDesignContext(dir)
    check("ui-tokens tailwind colors extracted incl. nested scale", c.tokens.get("tailwind.colors.primary")?.value === "#ff0000" && c.tokens.get("tailwind.colors.brand.900")?.value === "#111111")
    check("ui-tokens tailwind fontSize extracted", c.tokens.get("tailwind.fontSize.2xl")?.value === "1.5rem")
    check("ui-tokens tailwind provenance", c.tokens.get("tailwind.colors.primary")?.kind === "tailwind" && c.tokens.get("tailwind.colors.primary")?.source === "tailwind.config.js")

    const empty = mkdtempSync(join(tmpdir(), "slop-ui-tokens-empty-"))
    try {
      const e = loadProjectDesignContext(empty)
      check("ui-tokens missing files yield empty context", e.tokens.size === 0 && e.allowTokens.size === 0 && e.cssVars.size === 0)
      writeFileSync(join(empty, "tokens.json"), "{not json")
      const bad = loadProjectDesignContext(empty)
      check("ui-tokens unparseable json yields empty context", bad.tokens.size === 0 && bad.allowTokens.size === 0)
      check("ui-tokens unparseable json is reported", bad.problems.length === 1 && bad.problems[0].rel === "tokens.json")
      const hits = checkUi(["."], empty).filter((f) => f.rule === "ui/token-file-unparseable")
      check("ui scan emits unparseable token advisory", hits.length === 1 && hits[0].severity === "advisory" && hits[0].rel === "tokens.json")
    } finally {
      rmSync(empty, { recursive: true, force: true })
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
