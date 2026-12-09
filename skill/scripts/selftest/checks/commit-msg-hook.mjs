import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, sep } from "node:path"

const SLOPPY_MESSAGE = "This commit adds a comprehensive overhaul.\nRobust seamless pivotal updates.\n- ✨ feat: parser\n# Please enter the commit message\n"
const CLEAN_MESSAGE = "fix(parser): reject empty frames\n\nVendor sends zero-length payloads after reconnect.\n"
const STRICT_PROSE_MESSAGE = "fix(parser): reject empty frames\n\nAll tests pass.\n"
const COMMENTED_PROSE_MESSAGE = "fix(parser): reject empty frames\n\n# All tests pass.\n# ------------------------ >8 ------------------------\nAll tests pass.\nThis commit adds a comprehensive overhaul.\n"

export default async function ({ check, runCli, selfPath }) {
  const git = (cwd, args) => {
    const res = spawnSync("git", ["-c", "user.email=slop@test", "-c", "user.name=slop", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" })
    return { status: res.status ?? 1, out: `${res.stdout ?? ""}${res.stderr ?? ""}` }
  }
  const initRepo = (prefix) => {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    git(dir, ["init", "-q", "-b", "main"])
    return dir
  }

  const scanDir = initRepo("slop-gate-commit-scan-")
  try {
    writeFileSync(join(scanDir, "message.txt"), SLOPPY_MESSAGE)
    const sloppy = runCli(["--prose", "--commit-msg", "--input", "message.txt"], scanDir)
    check(
      "commit-msg-scan: сырое сообщение проверяется meta-правилами advisory [exit 0]",
      sloppy.status === 0 && sloppy.out.includes("meta/commit-opener") && sloppy.out.includes("meta/ai-signature") && sloppy.out.includes("meta/emoji-bullet") && sloppy.out.includes("[advisory]"),
      `exit ${sloppy.status}: ${sloppy.out.slice(0, 500)}`,
    )
    const strictMeta = runCli(["--prose", "--commit-msg", "--input", "message.txt", "--strict"], scanDir)
    check(
      "commit-msg-scan: advisory не блокирует даже под --strict [exit 0]",
      strictMeta.status === 0 && strictMeta.out.includes("meta/commit-opener"),
      `exit ${strictMeta.status}: ${strictMeta.out.slice(0, 300)}`,
    )
    writeFileSync(join(scanDir, "strict-prose.txt"), STRICT_PROSE_MESSAGE)
    const strictProse = runCli(["--prose", "--commit-msg", "--input", "strict-prose.txt", "--strict"], scanDir)
    check(
      "commit-msg-scan: prose warning блокирует под --strict [exit 1]",
      strictProse.status === 1 && strictProse.out.includes("prose/pr-slop"),
      `exit ${strictProse.status}: ${strictProse.out.slice(0, 400)}`,
    )
    writeFileSync(join(scanDir, "commented.txt"), COMMENTED_PROSE_MESSAGE)
    const commented = runCli(["--prose", "--commit-msg", "--input", "commented.txt", "--strict"], scanDir)
    check(
      "commit-msg-scan: git comments и scissors-часть не сканируются [exit 0]",
      commented.status === 0 && !commented.out.includes("prose/") && !commented.out.includes("meta/"),
      `exit ${commented.status}: ${commented.out.slice(0, 400)}`,
    )
    writeFileSync(join(scanDir, "clean.txt"), CLEAN_MESSAGE)
    const clean = runCli(["--prose", "--commit-msg", "--input", "clean.txt"], scanDir)
    check(
      "commit-msg-scan: чистое сообщение проходит без meta-находок [exit 0]",
      clean.status === 0 && !clean.out.includes("meta/"),
      `exit ${clean.status}: ${clean.out.slice(0, 300)}`,
    )
    writeFileSync(join(scanDir, ".stop-ai-slop.yaml"), "harnessRules:\n  meta/commit-opener: error\n")
    const remapped = runCli(["--prose", "--commit-msg", "--input", "message.txt"], scanDir)
    check(
      "commit-msg-scan: harnessRules error remap делает meta находку blocking [exit 1]",
      remapped.status === 1 && remapped.out.includes("meta/commit-opener [error]"),
      `exit ${remapped.status}: ${remapped.out.slice(0, 400)}`,
    )
  } finally {
    rmSync(scanDir, { recursive: true, force: true })
  }

  const dir = initRepo("slop-gate-commit-hook-")
  try {
    writeFileSync(join(dir, "a.ts"), "const x = 1\n")
    git(dir, ["add", "a.ts"])
    git(dir, ["commit", "-q", "-m", "init"])
    const installed = runCli(["--install"], dir)
    const hookPath = join(dir, ".git", "hooks", "commit-msg")
    const hook = existsSync(hookPath) ? readFileSync(hookPath, "utf8") : ""
    check(
      "install-commit-msg: --install пишет commit-msg hook с raw commit scan и fail-closed propagation",
      installed.status === 0 &&
        existsSync(join(dir, ".git", "hooks", "pre-commit")) &&
        hook.includes('--prose --commit-msg --input "$1"') &&
        hook.includes("status=$?") &&
        hook.includes('exit "$status"'),
      `exit ${installed.status}: ${hook.slice(0, 500)}`,
    )

    writeFileSync(join(dir, "a.ts"), "const x = 1\nconst y = 2\n")
    git(dir, ["add", "a.ts"])
    const sloppyCommit = git(dir, ["commit", "-m", SLOPPY_MESSAGE])
    check(
      "commit-msg-hook: advisory-находки печатаются, но не блокируют коммит [exit 0]",
      sloppyCommit.status === 0 && sloppyCommit.out.includes("meta/commit-opener"),
      `exit ${sloppyCommit.status}: ${sloppyCommit.out.slice(0, 700)}`,
    )

    const abs = selfPath.split(sep).join("/")
    const missing = join(dir, "missing-scan.mjs").split(sep).join("/")
    const originalHook = readFileSync(hookPath, "utf8")
    writeFileSync(hookPath, originalHook.split(abs).join(missing))
    writeFileSync(join(dir, "a.ts"), "const x = 1\nconst y = 2\nconst z = 3\n")
    git(dir, ["add", "a.ts"])
    const missingScanner = git(dir, ["commit", "-m", CLEAN_MESSAGE])
    check(
      "commit-msg-hook: отсутствующий сканер блокирует коммит в closed mode [nonzero]",
      missingScanner.status !== 0,
      `exit ${missingScanner.status}: ${missingScanner.out.slice(0, 500)}`,
    )

    const operational = join(dir, "operational-scan.mjs").split(sep).join("/")
    writeFileSync(join(dir, "operational-scan.mjs"), "process.exit(2)\n")
    writeFileSync(hookPath, originalHook.split(abs).join(operational))
    writeFileSync(join(dir, "a.ts"), "const x = 1\nconst y = 2\nconst z = 3\nconst w = 4\n")
    git(dir, ["add", "a.ts"])
    const operationalError = git(dir, ["commit", "-m", CLEAN_MESSAGE])
    check(
      "commit-msg-hook: exit 2 сканера блокирует коммит в closed mode [nonzero]",
      operationalError.status !== 0,
      `exit ${operationalError.status}: ${operationalError.out.slice(0, 500)}`,
    )

    writeFileSync(hookPath, originalHook)
    const uninstalled = runCli(["--uninstall"], dir)
    check(
      "uninstall-commit-msg: --uninstall удаляет pre-commit и commit-msg hook, содержащие только наш блок",
      uninstalled.status === 0 && !existsSync(join(dir, ".git", "hooks", "pre-commit")) && !existsSync(hookPath),
      `exit ${uninstalled.status}: ${uninstalled.out.slice(0, 500)}`,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }

  const openDir = initRepo("slop-gate-commit-open-")
  try {
    writeFileSync(join(openDir, "a.ts"), "const x = 1\n")
    git(openDir, ["add", "a.ts"])
    git(openDir, ["commit", "-q", "-m", "init"])
    const installed = runCli(["--install", "--hook-failure", "open"], openDir)
    const hookPath = join(openDir, ".git", "hooks", "commit-msg")
    const originalHook = existsSync(hookPath) ? readFileSync(hookPath, "utf8") : ""
    const abs = selfPath.split(sep).join("/")
    const missing = join(openDir, "missing-scan.mjs").split(sep).join("/")
    writeFileSync(hookPath, originalHook.split(abs).join(missing))
    writeFileSync(join(openDir, "a.ts"), "const x = 1\nconst y = 2\n")
    git(openDir, ["add", "a.ts"])
    const missingScanner = git(openDir, ["commit", "-m", CLEAN_MESSAGE])
    check(
      "commit-msg-hook: open mode пропускает missing-scanner exit 1 без slop-gate output",
      installed.status === 0 && missingScanner.status === 0,
      `install ${installed.status}, commit ${missingScanner.status}: ${missingScanner.out.slice(0, 500)}`,
    )
    const operational = join(openDir, "operational-scan.mjs").split(sep).join("/")
    writeFileSync(join(openDir, "operational-scan.mjs"), "process.exit(2)\n")
    writeFileSync(hookPath, originalHook.split(abs).join(operational))
    writeFileSync(join(openDir, "a.ts"), "const x = 1\nconst y = 2\nconst z = 3\n")
    git(openDir, ["add", "a.ts"])
    const operationalError = git(openDir, ["commit", "-m", CLEAN_MESSAGE])
    check(
      "commit-msg-hook: open mode propagates scanner exit 2",
      operationalError.status !== 0,
      `commit ${operationalError.status}: ${operationalError.out.slice(0, 500)}`,
    )
    const findingsScanner = join(openDir, "findings-scan.mjs").split(sep).join("/")
    writeFileSync(join(openDir, "findings-scan.mjs"), 'console.log("src/a.ts:1 vend/step-numbered [error] step-numbered comment")\nconsole.log("slop-gate: 1 finding(s), 1 error(s)")\nprocess.exit(1)\n')
    writeFileSync(hookPath, originalHook.split(abs).join(findingsScanner))
    writeFileSync(join(openDir, "a.ts"), "const x = 1\nconst y = 2\nconst z = 3\nconst w = 4\n")
    git(openDir, ["add", "a.ts"])
    const findingsCommit = git(openDir, ["commit", "-m", CLEAN_MESSAGE])
    check(
      "commit-msg-hook: open mode still blocks exit 1 with slop findings [nonzero]",
      findingsCommit.status !== 0,
      `commit ${findingsCommit.status}: ${findingsCommit.out.slice(0, 500)}`,
    )
    const degradedScanner = join(openDir, "degraded-scan.mjs").split(sep).join("/")
    writeFileSync(join(openDir, "degraded-scan.mjs"), 'console.error("Error: some scanner-internal failure without findings")\nprocess.exit(1)\n')
    writeFileSync(hookPath, originalHook.split(abs).join(degradedScanner))
    writeFileSync(join(openDir, "a.ts"), "const x = 1\nconst y = 2\nconst z = 3\nconst w = 4\nconst v = 5\n")
    git(openDir, ["add", "a.ts"])
    const degradedCommit = git(openDir, ["commit", "-m", CLEAN_MESSAGE])
    check(
      "commit-msg-hook: open mode passes exit 1 without findings, loudly [exit 0]",
      degradedCommit.status === 0 && degradedCommit.out.includes("hook-failure=open"),
      `commit ${degradedCommit.status}: ${degradedCommit.out.slice(0, 500)}`,
    )
  } finally {
    rmSync(openDir, { recursive: true, force: true })
  }

  const strictDir = initRepo("slop-gate-commit-strict-")
  try {
    writeFileSync(join(strictDir, "a.ts"), "const x = 1\n")
    git(strictDir, ["add", "a.ts"])
    git(strictDir, ["commit", "-q", "-m", "init"])
    const foreign = "#!/bin/sh\necho foreign commit-msg\n"
    writeFileSync(join(strictDir, ".git", "hooks", "commit-msg"), foreign)
    const installed = runCli(["--install", "--strict"], strictDir)

    writeFileSync(join(strictDir, "a.ts"), "const x = 1\nconst y = 2\n")
    git(strictDir, ["add", "a.ts"])
    const blocked = git(strictDir, ["commit", "-m", STRICT_PROSE_MESSAGE])
    check(
      "commit-msg-hook: strict hook блокирует prose warning [nonzero]",
      installed.status === 0 && blocked.status !== 0 && blocked.out.includes("prose/pr-slop"),
      `install ${installed.status}, commit ${blocked.status}: ${blocked.out.slice(0, 700)}`,
    )

    const uninstalled = runCli(["--uninstall"], strictDir)
    const hookPath = join(strictDir, ".git", "hooks", "commit-msg")
    const remaining = existsSync(hookPath) ? readFileSync(hookPath, "utf8") : ""
    check(
      "uninstall-commit-msg: чужое содержимое commit-msg hook сохраняется",
      uninstalled.status === 0 && remaining.includes("echo foreign commit-msg") && !remaining.includes("stop-ai-slop:begin") && !existsSync(join(strictDir, ".git", "hooks", "pre-commit")),
      `exit ${uninstalled.status}: ${remaining.slice(0, 400)}`,
    )
  } finally {
    rmSync(strictDir, { recursive: true, force: true })
  }

  const corruptDir = initRepo("slop-gate-commit-corrupt-")
  try {
    writeFileSync(join(corruptDir, "package.json"), '{"name":"fixture"}\n')
    const installed = runCli(["--install"], corruptDir)
    const precommitPath = join(corruptDir, ".git", "hooks", "pre-commit")
    writeFileSync(precommitPath, Buffer.from([0xff, 0xfe, 0x61]))
    const uninstalled = runCli(["--uninstall"], corruptDir)
    check(
      "uninstall-commit-msg: битый pre-commit не мешает удалить commit-msg блок [exit 2]",
      installed.status === 0 && uninstalled.status === 2 && !existsSync(join(corruptDir, ".git", "hooks", "commit-msg")) && readFileSync(precommitPath).length === 3,
      `install ${installed.status}, uninstall ${uninstalled.status}: ${uninstalled.out.slice(0, 500)}`,
    )
  } finally {
    rmSync(corruptDir, { recursive: true, force: true })
  }
}
