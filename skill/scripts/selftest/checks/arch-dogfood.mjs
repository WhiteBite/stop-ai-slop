import { checkArch } from "../../src/arch/checks.mjs"
import { checkDrift } from "../../src/drift/checks.mjs"

export default async function ({ check, selfRoot }) {
  const archFindings = checkArch(["skill/scripts/src"], selfRoot, { maxFileLines: 10000, maxDirEntries: 1000 })
  const cycles = archFindings.filter((f) => f.rule === "arch/module-cycle")
  check(
    "arch-dogfood: skill/scripts/src/ имеет 0 циклов импортов (Tarjan SCC)",
    cycles.length === 0,
    cycles.map((c) => c.reason).join(" | "),
  )

  const driftFindings = checkDrift(["."], selfRoot, {})
  check(
    "drift-dogfood: репозиторий имеет 0 drift/unresolved-import и 0 drift/broken-doc-ref",
    driftFindings.length === 0,
    driftFindings.map((f) => `${f.rule} ${f.rel}:${f.lineNo} ${f.reason}`).join(" | "),
  )
}
