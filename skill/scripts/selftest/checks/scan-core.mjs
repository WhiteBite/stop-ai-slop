import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { applyGeneratedFilter, generatedVisible, scanFileText, scanFiles, scanProfile, scanRel } from "../../src/runtime/git.mjs"
import { scanFilesCached } from "../../src/ops/cache.mjs"
import { toRelPhysical } from "../../src/runtime/paths.mjs"
import { PROFILES, profileFor } from "../../src/profiles.mjs"

export default async function ({ check }) {
  const root = mkdtempSync(join(tmpdir(), "slop-scan-core-"))
  try {
    const file = join(root, "a.ts")
    writeFileSync(file, "// alpha\n// beta    \n")
    const plain = scanFiles([file], root)
    const cached = scanFilesCached([file], root).findings
    check(
      "scan-core: cached and plain scans emit identical findings",
      plain.length > 0 && JSON.stringify(plain) === JSON.stringify(cached),
      `plain=${plain.length} cached=${cached.length}`,
    )
    check(
      "scan-core: finding rel is the git-visible path",
      plain.every((f) => f.rel === "a.ts"),
      JSON.stringify(plain.map((f) => f.rel)),
    )
    check("scan-core: scanRel resolves the physical path", scanRel(root, file) === toRelPhysical(root, file) && scanRel(root, file) === "a.ts")
    check("scan-core: scanFileText matches scanFiles", JSON.stringify(scanFileText(root, file, "// alpha\n// beta    \n", null, null)) === JSON.stringify(plain))
    const mixed = [
      { rule: "multi-line-comment", severity: "warning" },
      { rule: "vend/bidi-controls", severity: "error" },
    ]
    check("scan-core: generated files keep only security rules", applyGeneratedFilter(mixed, true).length === 1 && applyGeneratedFilter(mixed, true)[0].rule === "vend/bidi-controls")
    check("scan-core: generatedVisible applies the gitattr context", generatedVisible(mixed, "a.ts", "// alpha\n", { gitattr: () => true }).length === 1)
    check("scan-core: unknown extension falls back to legacy", scanProfile(join(root, "x.zzz")) === PROFILES.legacy)
    check("scan-core: known extension keeps its profile", scanProfile(file) === profileFor(file) && scanProfile(file) !== PROFILES.legacy)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
