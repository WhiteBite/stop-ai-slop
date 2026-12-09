import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const git = (cwd, args) => execFileSync("git", ["-c", "user.email=slop@test", "-c", "user.name=slop", ...args], { cwd, stdio: "pipe" })

function tempRepo(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  git(dir, ["init", "-q", "-b", "main"])
  return dir
}

export default async function ({ check, selfPath }) {
  const runCli = (args, cwd, env) => {
    const res = spawnSync(process.execPath, [selfPath, ...args], { cwd, encoding: "utf8", env })
    return { status: res.status ?? 1, out: `${res.stdout ?? ""}${res.stderr ?? ""}` }
  }
  const enEnv = { ...process.env, STOP_AI_SLOP_LANG: "en" }
  const dir = tempRepo("slop-gate-cli-coherence-")
  try {
    writeFileSync(join(dir, "clean.ts"), "const x = 1\n")
    const scanNotFirst = runCli(["--lang", "en", "scan", "."], dir, enEnv)
    check(
      "cli-coherence: legacy scan command is positional and must be first",
      scanNotFirst.status === 2 && scanNotFirst.out.includes("legacy scan command is only valid as the first argument"),
      `exit ${scanNotFirst.status}: ${scanNotFirst.out}`,
    )
    const conflict = runCli(["--fix", "--arch"], dir, enEnv)
    check(
      "cli-coherence: conflicting modes fail with canonical ordered names",
      conflict.status === 2 && conflict.out.includes("conflicting modes: --fix and --arch"),
      `exit ${conflict.status}: ${conflict.out}`,
    )
    const helpConflict = runCli(["--fix", "--arch", "--help"], dir, enEnv)
    check("cli-coherence: --help wins over mode conflicts", helpConflict.status === 0 && helpConflict.out.includes("Scan and gate:"), `exit ${helpConflict.status}`)
    const boolValue = runCli(["--strict=true"], dir, enEnv)
    check("cli-coherence: boolean flags reject values", boolValue.status === 2 && boolValue.out.includes("--strict does not take a value"), boolValue.out)
    const duplicate = runCli(["--format", "json", "--format", "text"], dir, enEnv)
    check("cli-coherence: non-repeatable value flags reject duplicates", duplicate.status === 2 && duplicate.out.includes("duplicate option --format"), duplicate.out)
    const wrongMode = runCli(["--cache", "--arch"], dir, enEnv)
    check("cli-coherence: scan-only flags name their valid modes", wrongMode.status === 2 && wrongMode.out.includes("--cache is only valid with scan"), `exit ${wrongMode.status}: ${wrongMode.out}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }

  const pathDir = tempRepo("slop-gate-path-base-")
  try {
    mkdirSync(join(pathDir, "deep"), { recursive: true })
    writeFileSync(join(pathDir, "slop.ts"), "// first line of the block\n// second line of the block\nconst x = 1\n")
    writeFileSync(join(pathDir, "deep", "clean.ts"), "const x = 1\n")
    const deep = join(pathDir, "deep")
    const cwdBase = runCli(["scan", "."], deep, enEnv)
    const repoBase = runCli(["scan", "--path-base", "repo", "."], deep, enEnv)
    check(
      "cli-coherence: --path-base cwd scans cwd while repo restores root-relative paths",
      cwdBase.status === 0 && cwdBase.out.includes("path base=cwd") && repoBase.status === 1 && repoBase.out.includes("slop.ts:1"),
      `cwd ${cwdBase.status}: ${cwdBase.out.slice(0, 200)}; repo ${repoBase.status}: ${repoBase.out.slice(0, 240)}`,
    )
  } finally {
    rmSync(pathDir, { recursive: true, force: true })
  }

  const configDir = tempRepo("slop-gate-config-strict-")
  try {
    writeFileSync(join(configDir, "a.ts"), "const x = 1\n")
    writeFileSync(join(configDir, ".stop-ai-slop.yaml"), "maxCommentLenght: 100\n")
    const typo = runCli(["scan", "."], configDir, enEnv)
    check(
      "cli-coherence: unknown config keys fail with did-you-mean",
      typo.status === 2 && typo.out.includes('unknown config key "maxCommentLenght"') && typo.out.includes('did you mean "maxCommentLength"'),
      `exit ${typo.status}: ${typo.out}`,
    )
    writeFileSync(join(configDir, ".stop-ai-slop.yaml"), "x-local: true\nexcludePaths: [a.ts, dist]\n")
    const inline = runCli(["scan", "."], configDir, enEnv)
    check("cli-coherence: x- keys are exempt and inline lists parse", inline.status === 0, `exit ${inline.status}: ${inline.out}`)
    writeFileSync(join(configDir, ".stop-ai-slop.yaml"), "configVersion: 2\nunknownKey: true\nbroken line\n")
    const legacy = runCli(["scan", "."], configDir, enEnv)
    check(
      "cli-coherence: configVersion 2 warns and ignores legacy lines",
      legacy.status === 0 && legacy.out.includes('unknown config key "unknownKey" ignored') && legacy.out.includes("malformed config line ignored"),
      `exit ${legacy.status}: ${legacy.out}`,
    )
  } finally {
    rmSync(configDir, { recursive: true, force: true })
  }

  const baseDir = tempRepo("slop-gate-baseline-safety-")
  try {
    writeFileSync(join(baseDir, "a.ts"), "// first line of the block\n// second line of the block\nconst x = 1\n")
    const first = runCli(["--baseline-write"], baseDir, enEnv)
    const repeat = runCli(["--baseline-write"], baseDir, enEnv)
    const dry = runCli(["--baseline-write", "--dry-run"], baseDir, enEnv)
    const scoped = runCli(["--baseline-write", "a.ts"], baseDir, enEnv)
    const forced = runCli(["--baseline-write", "--force"], baseDir, enEnv)
    check(
      "cli-coherence: baseline write is force/dry-run/merge safe",
      first.status === 0 &&
        repeat.status === 2 &&
        repeat.out.includes("use --force") &&
        dry.status === 0 &&
        dry.out.includes("would write") &&
        scoped.status === 2 &&
        scoped.out.includes("requires --merge") &&
        forced.status === 0,
      `first ${first.status}, repeat ${repeat.status}, dry ${dry.status}, scoped ${scoped.status}, forced ${forced.status}`,
    )
    writeFileSync(join(baseDir, "stop-ai-slop.baseline.txt"), "not a baseline line\n")
    const malformed = runCli(["scan", "."], baseDir, enEnv)
    const reset = runCli(["--baseline-write", "--force", "--reset"], baseDir, enEnv)
    const body = readFileSync(join(baseDir, "stop-ai-slop.baseline.txt"), "utf8")
    check(
      "cli-coherence: malformed baselines fail reads and --force --reset is the escape hatch",
      malformed.status === 2 && malformed.out.includes("malformed baseline line") && reset.status === 0 && body.includes("fp:"),
      `malformed ${malformed.status}: ${malformed.out.slice(0, 200)}; reset ${reset.status}`,
    )
  } finally {
    rmSync(baseDir, { recursive: true, force: true })
  }
}
