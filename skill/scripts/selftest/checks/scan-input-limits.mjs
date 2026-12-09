import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { execFileSync } from "node:child_process"
import { collectFiles, resetScanWarnings, scanFiles, assertScanCount } from "../../src/runtime/git.mjs"
import { currentLang, setLang } from "../../src/runtime/i18n.mjs"

function captureStderr(fn) {
  const original = console.error
  const lines = []
  console.error = (...args) => lines.push(args.join(" "))
  try {
    return { result: fn(), lines }
  } finally {
    console.error = original
  }
}

export default async function ({ check }) {
  const langBefore = currentLang()
  setLang("en")
  const root = mkdtempSync(join(tmpdir(), "slop-scan-input-"))
  try {
    const many = join(root, "many")
    mkdirSync(many)
    for (let i = 0; i < 10001; i++) writeFileSync(join(many, `f${String(i).padStart(5, "0")}.ts`), "// alpha\n")
    resetScanWarnings()
    const first = captureStderr(() => collectFiles([many], root))
    check(
      "scan-input: 10001 files truncate to 10000 instead of aborting",
      first.result.length === 10000,
      `collected ${first.result.length}`,
    )
    check(
      "scan-input: truncation warning names the total",
      first.lines.some((l) => l.includes("truncated") && l.includes("10002") || l.includes("truncated") && l.includes("10001")),
      JSON.stringify(first.lines),
    )
    resetScanWarnings()
    const second = collectFiles([many], root)
    check(
      "scan-input: truncation is deterministic across runs",
      JSON.stringify(first.result) === JSON.stringify(second) && first.result.every((f, i) => i === 0 || first.result[i - 1] < f),
      "order mismatch",
    )
    const synthetic = Array.from({ length: 10001 }, (_, i) => `z${String(10001 - i)}.ts`)
    resetScanWarnings()
    const asserted = captureStderr(() => assertScanCount(synthetic))
    check(
      "scan-input: assertScanCount sorts and truncates in place",
      synthetic.length === 10000 && synthetic[0] === "z1.ts" && asserted.lines.length === 1,
      `len ${synthetic.length} first ${synthetic[0]}`,
    )

    const sized = join(root, "sized")
    mkdirSync(sized)
    writeFileSync(join(sized, "small.ts"), "// alpha\n// beta    \n")
    writeFileSync(join(sized, "big.ts"), `// x\n${"a".repeat(5 * 1024 * 1024)}`)
    resetScanWarnings()
    const scan = captureStderr(() => scanFiles([join(sized, "small.ts"), join(sized, "big.ts")], sized))
    check(
      "scan-input: oversize file is skipped, not fatal",
      scan.result.length > 0 && scan.result.every((f) => f.rel === "small.ts"),
      `findings ${scan.result.length}`,
    )
    check(
      "scan-input: oversize skip warns on stderr",
      scan.lines.some((l) => l.includes("skipped") && l.includes("4 MiB")),
      JSON.stringify(scan.lines),
    )

    const ext = join(root, "ext")
    mkdirSync(join(ext, "junk"), { recursive: true })
    mkdirSync(join(ext, "src"))
    writeFileSync(join(ext, ".gitignore"), "junk/\n")
    writeFileSync(join(ext, "junk", "ignored.ts"), "// alpha\n")
    writeFileSync(join(ext, "src", "kept.ts"), "// alpha\n")
    let gitOk = true
    try {
      execFileSync("git", ["init", "-q"], { cwd: ext, stdio: "pipe" })
    } catch {
      gitOk = false
    }
    if (!gitOk) {
      check("scan-input: external scan respects the repo gitignore", true, "skip: git unavailable")
    } else {
      const outside = collectFiles([ext], root)
      check(
        "scan-input: external scan respects the repo gitignore",
        outside.some((f) => f.endsWith("kept.ts")) && !outside.some((f) => f.includes("ignored.ts")),
        JSON.stringify(outside),
      )
    }
  } finally {
    setLang(langBefore)
    rmSync(root, { recursive: true, force: true })
  }
}
