import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { RULES, RULE_BY_ID, KNOWN_FLAGS, CONFIG_KEYS, resolveLang, profileFor, detectCommentSlop, addedFromToolArgs, appendAudit, loadConfig, scanFiles, collectFiles, loadGitattributesGenerated, readDisk, benchDelta } from "../scan.mjs"
import { PROFILES } from "../src/profiles.mjs"

const CP = (...cps) => String.fromCodePoint(...cps)
const BS = CP(0x5c)
export async function runCorePart2({ check, skip, runCli, selfPath, dir, narrative, byRel }) {
    const artDir = mkdtempSync(join(tmpdir(), "slop-gate-art-"))
    try {
      const artSlop = "// removeSource rewrites rows\n// with fresh uuids zones vanish\nconst x = 1\n"
      for (const sub of ["venv", "build", "src"]) {
        mkdirSync(join(artDir, sub), { recursive: true })
        writeFileSync(join(artDir, sub, "slop.ts"), artSlop)
      }
      const artRun = runCli(["scan", "."], artDir)
      check(
        "art: venv/build пропускаются, src блокирует [exit 1]",
        artRun.status === 1 && artRun.out.includes("src/slop.ts") && !artRun.out.includes("venv") && !artRun.out.includes("build/"),
        artRun.out,
      )
    } finally {
      rmSync(artDir, { recursive: true, force: true })
    }
    const fixDir = mkdtempSync(join(tmpdir(), "slop-gate-fix-"))
    try {
      writeFileSync(
        join(fixDir, "fixme.ts"),
        [
          "// ====================",
          "// Payload normalizer for the ingest pipe.",
          "// Wire format lives in docs/ingest.md.",
          'import x from "y"',
          "",
          "function f() {",
          "  // Step 3: normalize the payload",
          "  const a = 1 // было так, стало иначе",
          "  const c = 3 // Step 2: init the thing",
          "  // removeSource rewrites rows",
          "  // with fresh uuids zones vanish",
          "  const b = 2",
          '  const esc = "' + BS + 'u200B"',
          "  return b",
          "}",
          "",
        ].join("\n"),
      )
      writeFileSync(
        join(fixDir, "supp-keep.ts"),
        "// stop-ai-slop-ignore-next-line multi-line-comment\n// первая строка легаси-блока\n// вторая строка легаси-блока\nconst x = 1\n",
      )
      const before = readFileSync(join(fixDir, "fixme.ts"), "utf8")
      const dry = runCli(["--fix", "--dry-run"], fixDir)
      const afterDry = readFileSync(join(fixDir, "fixme.ts"), "utf8")
      check(
        "fix-dry-run: печатает дифф и не меняет файл [exit 0]",
        dry.status === 0 && dry.out.includes("--- a/fixme.ts") && dry.out.includes("-// ====================") && afterDry === before,
        `exit ${dry.status}: ${dry.out.slice(0, 300)}`,
      )
      const applied = runCli(["--fix"], fixDir)
      const after = readFileSync(join(fixDir, "fixme.ts"), "utf8")
      check(
        "fix: механические правила применены, escape-форма и код целы",
        applied.status === 1 &&
          !after.includes("====================") &&
          !after.includes("Payload normalizer") &&
          !after.includes("Step 3") &&
          after.includes("// normalize the payload") &&
          after.includes("const c = 3 // init the thing") &&
          after.includes("const a = 1\n") &&
          !after.includes("было так, стало иначе") &&
          !after.includes("removeSource") &&
          after.includes(BS + "u200B") &&
          after.includes('import x from "y"') &&
          after.includes("return b"),
        `exit ${applied.status}: ${after}`,
      )
      check(
        "fix: escape-форма zero-width сохранена в файле и больше не флагается [exit 1]",
        !applied.out.includes("vend/zero-width-chars"),
        applied.out,
      )
      const suppAfter = readFileSync(join(fixDir, "supp-keep.ts"), "utf8")
      check(
        "fix: suppression-директива и подавленный код не тронуты",
        suppAfter.includes("stop-ai-slop-ignore-next-line") && suppAfter.includes("первая строка легаси-блока"),
        suppAfter,
      )
      const second = runCli(["--fix"], fixDir)
      const afterSecond = readFileSync(join(fixDir, "fixme.ts"), "utf8")
      check("fix: повторный запуск идемпотентен", afterSecond === after, `exit ${second.status}`)
    } finally {
      rmSync(fixDir, { recursive: true, force: true })
    }
    const auditPath = join(dir, "audit.jsonl")
    appendAudit({ verdict: "blocked", tool: "write", filePath: "a.ts", rules: ["multi-line-comment"] }, auditPath)
    appendAudit({ verdict: "passed", tool: "edit", filePath: "b.ts", added: 3 }, auditPath)
    const auditEnv = { ...process.env, STOP_AI_SLOP_LOG: auditPath }
    const auditRun = runCli(["--audit"], dir, auditEnv)
    check(
      "audit: --audit печатает счётчики и записи",
      auditRun.status === 0 && auditRun.out.includes("blocked: 1") && auditRun.out.includes("passed: 1") && auditRun.out.includes("a.ts"),
      auditRun.out,
    )
    const auditEmpty = runCli(["--audit"], dir, { ...process.env, STOP_AI_SLOP_LOG: join(dir, "nope.jsonl") })
    check("audit: пустой лог [exit 0]", auditEmpty.status === 0 && auditEmpty.out.includes("аудит-лог пуст"), auditEmpty.out)
    const repoDir = mkdtempSync(join(tmpdir(), "slop-gate-diff-"))
    try {
      const git = (args) =>
        execFileSync(
          "git",
          ["-c", "user.email=slop@test", "-c", "user.name=slop", "-c", "commit.gpgsign=false", ...args],
          { cwd: repoDir, stdio: "pipe" },
        )
      git(["init", "-q", "-b", "main"])
      writeFileSync(join(repoDir, "clean.ts"), "const x = 1\n")
      git(["add", "clean.ts"])
      git(["commit", "-q", "-m", "init"])
      git(["checkout", "-q", "-b", "slop"])
      writeFileSync(join(repoDir, "clean.ts"), "const x = 1\n" + narrative + "\n")
      git(["add", "clean.ts"])
      git(["commit", "-q", "-m", "slop"])
      let diffBlocked = false
      try {
        execFileSync(process.execPath, [selfPath, "--diff", "main"], { cwd: repoDir, stdio: "pipe" })
      } catch (error) {
        diffBlocked = error.status === 1
      }
      check("diff: slop-ветка против main блокируется [exit 1]", diffBlocked)
      git(["checkout", "-q", "main"])
      let diffClean = true
      let diffCleanDetail = null
      try {
        execFileSync(process.execPath, [selfPath, "--diff", "main"], { cwd: repoDir, stdio: "pipe" })
      } catch (error) {
        diffClean = false
        diffCleanDetail = `exit ${error.status}`
      }
      check("diff: main без diff против себя проходит [exit 0]", diffClean, diffCleanDetail)
    } finally {
      rmSync(repoDir, { recursive: true, force: true })
    }
    const gitScanDir = mkdtempSync(join(tmpdir(), "slop-gate-gitscan-"))
    try {
      const gitG = (args) =>
        execFileSync("git", ["-c", "user.email=slop@test", "-c", "user.name=slop", "-c", "commit.gpgsign=false", ...args], {
          cwd: gitScanDir,
          stdio: "pipe",
        })
      gitG(["init", "-q", "-b", "main"])
      writeFileSync(join(gitScanDir, ".gitignore"), "ignored/\n")
      mkdirSync(join(gitScanDir, "ignored"))
      writeFileSync(join(gitScanDir, "ignored", "slop.ts"), narrative + "\nconst x = 1\n")
      writeFileSync(join(gitScanDir, "untracked.ts"), narrative + "\nconst x = 1\n")
      mkdirSync(join(gitScanDir, "src"))
      writeFileSync(join(gitScanDir, "src", "tracked.ts"), "const x = 1\n")
      gitG(["add", ".gitignore", "src/tracked.ts"])
      writeFileSync(join(gitScanDir, "models.g.dart"), narrative + "\nfinal x = 1\n")
      writeFileSync(join(gitScanDir, "genheader.ts"), "// Code generated by tool. DO NOT EDIT.\n" + narrative + "\nconst x = 1\n")
      gitG(["add", "models.g.dart", "genheader.ts"])
      const stagedGenRun = runCli(["--staged"], gitScanDir)
      check(
        "git-scan: --staged пропускает сгенерированные файлы [exit 0]",
        stagedGenRun.status === 0 && !stagedGenRun.out.includes("models.g.dart") && !stagedGenRun.out.includes("genheader.ts"),
        `exit ${stagedGenRun.status}: ${stagedGenRun.out}`,
      )
      const gitScanRun = runCli(["scan", "."], gitScanDir)
      check(
        "git-scan: gitignored пропускается, untracked не-ignored виден [exit 1]",
        gitScanRun.status === 1 && gitScanRun.out.includes("untracked.ts") && !gitScanRun.out.includes("ignored/"),
        `exit ${gitScanRun.status}: ${gitScanRun.out}`,
      )
    } finally {
      rmSync(gitScanDir, { recursive: true, force: true })
    }
    const warnDir = mkdtempSync(join(tmpdir(), "slop-gate-strict-"))
    try {
      writeFileSync(join(warnDir, "warn.ts"), "// Step 3: normalize the payload\nconst x = 1\n")
      let strictDefault = true
      let strictDefaultDetail = null
      try {
        execFileSync(process.execPath, [selfPath], { cwd: warnDir, stdio: "pipe" })
      } catch (error) {
        strictDefault = false
        strictDefaultDetail = `exit ${error.status}`
      }
      check("strict: warning без --strict не блокирует [exit 0]", strictDefault, strictDefaultDetail)
      let strictBlocked = false
      try {
        execFileSync(process.execPath, [selfPath, "--strict"], { cwd: warnDir, stdio: "pipe" })
      } catch (error) {
        strictBlocked = error.status === 1
      }
      check("strict: --strict превращает warning в блокировку [exit 1]", strictBlocked)
    } finally {
      rmSync(warnDir, { recursive: true, force: true })
    }
    const crlfDir = mkdtempSync(join(tmpdir(), "slop-gate-crlf-"))
    try {
      const gitC = (args) =>
        execFileSync(
          "git",
          ["-c", "core.autocrlf=false", "-c", "user.email=slop@test", "-c", "user.name=slop", "-c", "commit.gpgsign=false", ...args],
          { cwd: crlfDir, stdio: "pipe" },
        )
      gitC(["init", "-q", "-b", "main"])
      writeFileSync(join(crlfDir, "crlf.ts"), "const a = 1\r\nconst b = 2\r\n")
      gitC(["add", "crlf.ts"])
      gitC(["commit", "-q", "-m", "init"])
      writeFileSync(join(crlfDir, "crlf.ts"), "const a = 1\r\n// " + "x".repeat(117) + "\r\nconst b = 2\r\n")
      gitC(["add", "crlf.ts"])
      const crlfRun = runCli(["--staged"], crlfDir)
      check("crlf: комментарий ровно 120 символов в CRLF-файле проходит [exit 0]", crlfRun.status === 0, crlfRun.out)
    } finally {
      rmSync(crlfDir, { recursive: true, force: true })
    }
    const uniDir = mkdtempSync(join(tmpdir(), "slop-gate-quotepath-"))
    try {
      const gitU = (args) =>
        execFileSync("git", ["-c", "user.email=slop@test", "-c", "user.name=slop", "-c", "commit.gpgsign=false", ...args], {
          cwd: uniDir,
          stdio: "pipe",
        })
      gitU(["init", "-q", "-b", "main"])
      writeFileSync(join(uniDir, "clean.ts"), "const x = 1\n")
      gitU(["add", "clean.ts"])
      gitU(["commit", "-q", "-m", "init"])
      writeFileSync(join(uniDir, "файл.ts"), "// первая строка блока\n// вторая строка блока\nconst x = 1\n")
      gitU(["add", "файл.ts"])
      const beforeBaseline = runCli(["--staged"], uniDir)
      check("quotepath: --staged печатает читаемый не-ASCII путь", beforeBaseline.out.includes("файл.ts:1"), beforeBaseline.out)
      runCli(["--baseline-write"], uniDir)
      const afterBaseline = runCli(["--staged"], uniDir)
      check("quotepath: baseline не скрывает добавленные строки в --staged [exit 1]", afterBaseline.status === 1 && afterBaseline.out.includes("файл.ts:1"), afterBaseline.out)
      const fullWithBaseline = runCli(["scan"], uniDir)
      check("quotepath: полный scan применяет baseline к не-ASCII пути [exit 0]", fullWithBaseline.status === 0, fullWithBaseline.out)
    } finally {
      rmSync(uniDir, { recursive: true, force: true })
    }
    const hookDir = mkdtempSync(join(tmpdir(), "slop-gate-hookbit-"))
    try {
      execFileSync("git", ["-c", "user.email=slop@test", "-c", "user.name=slop", "init", "-q", "-b", "main"], {
        cwd: hookDir,
        stdio: "pipe",
      })
      runCli(["--install"], hookDir)
      runCli(["--install"], hookDir)
      if (process.platform === "win32") {
        skip("install: git hooks исполняемые на POSIX", "win32 не хранит POSIX exec-бит; git запускает hook через sh")
      } else {
        const precommitMode = statSync(join(hookDir, ".git", "hooks", "pre-commit")).mode
        const commitMsgMode = statSync(join(hookDir, ".git", "hooks", "commit-msg")).mode
        check("install: git hooks исполняемые на POSIX", (precommitMode & 0o111) !== 0 && (commitMsgMode & 0o111) !== 0, `${precommitMode.toString(8)}/${commitMsgMode.toString(8)}`)
      }
    } finally {
      rmSync(hookDir, { recursive: true, force: true })
    }
    const errDir = mkdtempSync(join(tmpdir(), "slop-gate-errors-"))
    try {
      execFileSync("git", ["-c", "user.email=slop@test", "-c", "user.name=slop", "init", "-q", "-b", "main"], {
        cwd: errDir,
        stdio: "pipe",
      })
      writeFileSync(join(errDir, "a.ts"), "const a = 1\n")
      execFileSync("git", ["add", "a.ts"], { cwd: errDir, stdio: "pipe" })
      execFileSync("git", ["-c", "user.email=slop@test", "-c", "user.name=slop", "commit", "-q", "-m", "init"], {
        cwd: errDir,
        stdio: "pipe",
      })
      const badRef = runCli(["--diff", "nonexistent-ref-xyz"], errDir)
      check(
        "errors: --diff с несуществующим ref [exit 2]",
        badRef.status === 2 && badRef.out.includes("git error") && badRef.out.includes("nonexistent-ref-xyz"),
        `exit ${badRef.status}: ${badRef.out}`,
      )
      const noRef = runCli(["--diff"], errDir)
      check("errors: --diff без ref [exit 2]", noRef.status === 2 && noRef.out.includes("ref"), `exit ${noRef.status}: ${noRef.out}`)
      const help = runCli(["--help"], errDir)
      check(
        "help: --help [exit 0] печатает режимы",
        help.status === 0 && help.out.includes("--staged") && help.out.includes("--diff"),
        `exit ${help.status}`,
      )
      const bogus = runCli(["--bogus-flag-xyz"], errDir)
      check("errors: неизвестный флаг [exit 2]", bogus.status === 2 && bogus.out.includes("--bogus-flag-xyz"), `exit ${bogus.status}: ${bogus.out}`)
    const badPath = runCli(["scan", "no-such-dir-xyz"], dir)
    check("errors: scan несуществующего пути [exit 2]", badPath.status === 2 && badPath.out.includes("no-such-dir-xyz"), `exit ${badPath.status}: ${badPath.out}`)
      const explainNoArg = runCli(["--explain"], errDir)
      check(
        "errors: --explain без аргумента [exit 2]",
        explainNoArg.status === 2 && !explainNoArg.out.includes("undefined"),
        `exit ${explainNoArg.status}: ${explainNoArg.out}`,
      )
    } finally {
      rmSync(errDir, { recursive: true, force: true })
    }
    const suppDiffDir = mkdtempSync(join(tmpdir(), "slop-gate-suppdiff-"))
    try {
      const gitS = (args) =>
        execFileSync("git", ["-c", "user.email=slop@test", "-c", "user.name=slop", "-c", "commit.gpgsign=false", ...args], {
          cwd: suppDiffDir,
          stdio: "pipe",
        })
      gitS(["init", "-q", "-b", "main"])
      writeFileSync(join(suppDiffDir, "clean.ts"), "const x = 1\n")
      gitS(["add", "clean.ts"])
      gitS(["commit", "-q", "-m", "init"])
      writeFileSync(join(suppDiffDir, "clean.ts"), "const x = 1\n// stop-ai-slop-ignore-file\n// было иначе, стало так\n")
      gitS(["add", "clean.ts"])
      const staged = runCli(["--staged"], suppDiffDir)
      check(
        "supp-diff: новая ignore-file в диффе не глушит слоп",
        staged.out.includes("changelog-marker"),
        `exit ${staged.status}: ${staged.out}`,
      )
      check("supp-diff: vend/self-suppression [warning]", staged.out.includes("vend/self-suppression"), staged.out)
      gitS(["commit", "-q", "-m", "slop"])
      writeFileSync(join(suppDiffDir, "clean.ts"), "const x = 1\n// stop-ai-slop-ignore-file changelog-marker\n// было иначе, стало так\n")
      const full = runCli(["scan", "."], suppDiffDir)
      check("supp-diff: в full-scan легаси-директива без причины глушит [exit 0]", full.status === 0, full.out)
      check("supp-diff: suppression-added молчит в full-scan", !full.out.includes("vend/suppression-added"), full.out)
      writeFileSync(join(suppDiffDir, "clean.ts"), "const x = 1\n// stop-ai-slop-ignore-file\n// было иначе, стало так\n")
      const blanket = runCli(["scan", "."], suppDiffDir)
      check("supp-diff: blanket-директива инертна и в full-scan [exit 1]", blanket.status === 1 && blanket.out.includes("changelog-marker"), blanket.out)
      writeFileSync(
        join(suppDiffDir, "clean.ts"),
        "const x = 1\n// stop-ai-slop-ignore-file multi-line-comment,changelog-marker -- grandfathered slop comment cleanup pending\n// стало иначе\n// и ещё было\n",
      )
      gitS(["add", "clean.ts"])
      const explicit = runCli(["--staged"], suppDiffDir)
      check("supp-diff: явный список правил в новой директиве подавляет [exit 0]", explicit.status === 0, explicit.out)
      check("supp-diff: vend/suppression-added [advisory] в диффе", explicit.out.includes("vend/suppression-added"), explicit.out)
      check("supp-diff: vend/suppression-used [advisory] в диффе", explicit.out.includes("vend/suppression-used"), explicit.out)
      writeFileSync(
        join(suppDiffDir, "clean.ts"),
        "const x = 1\n// stop-ai-slop-ignore-file multi-line-comment changelog-marker\n// стало иначе\n// и ещё было\n",
      )
      gitS(["add", "clean.ts"])
      const noReason = runCli(["--staged"], suppDiffDir)
      check("supp-diff: директива без причины в диффе инертна", noReason.out.includes("vend/self-suppression") && noReason.out.includes("changelog-marker"), noReason.out)
      writeFileSync(
        join(suppDiffDir, "clean.ts"),
        "const x = 1\n// stop-ai-slop-ignore-file vend/bogus-rule,changelog-marker -- unknown ids invalidate the directive\n// стало иначе\n// и ещё было\n",
      )
      gitS(["add", "clean.ts"])
      const unknownId = runCli(["--staged"], suppDiffDir)
      check("supp-diff: unknown-id инвалидирует директиву в диффе", unknownId.out.includes("vend/self-suppression") && unknownId.out.includes("changelog-marker"), unknownId.out)
    } finally {
      rmSync(suppDiffDir, { recursive: true, force: true })
    }
    const hooksPathDir = mkdtempSync(join(tmpdir(), "slop-gate-hookspath-"))
    try {
      execFileSync("git", ["-c", "user.email=slop@test", "-c", "user.name=slop", "init", "-q", "-b", "main"], {
        cwd: hooksPathDir,
        stdio: "pipe",
      })
      mkdirSync(join(hooksPathDir, ".husky", "_"), { recursive: true })
      execFileSync("git", ["config", "core.hooksPath", ".husky/_"], { cwd: hooksPathDir, stdio: "pipe" })
      runCli(["--install"], hooksPathDir)
      check(
        "install: hook пишется в core.hooksPath",
        existsSync(join(hooksPathDir, ".husky", "_", "pre-commit")) && existsSync(join(hooksPathDir, ".husky", "_", "commit-msg")),
        readdirSync(join(hooksPathDir, ".husky", "_")),
      )
    } finally {
      rmSync(hooksPathDir, { recursive: true, force: true })
    }
    const ihDir = mkdtempSync(join(tmpdir(), "slop-gate-install-hooks-"))
    const mpDir = mkdtempSync(join(tmpdir(), "slop-gate-hooks-merge-"))
    const bjDir = mkdtempSync(join(tmpdir(), "slop-gate-hooks-broken-"))
    const faDir = mkdtempSync(join(tmpdir(), "slop-gate-hooks-foreign-array-"))
    const voDir = mkdtempSync(join(tmpdir(), "slop-gate-hooks-vscode-"))
    try {
      const ihFiles = [".codex/hooks.json", ".devin/hooks.v1.json", ".github/hooks/stop-ai-slop.json"]
      const ihJson = (base, rel) => {
        try {
          return JSON.parse(readFileSync(join(base, rel), "utf8"))
        } catch {
          return null
        }
      }
      const ihBytes = (base) => ihFiles.map((f) => (existsSync(join(base, f)) ? readFileSync(join(base, f), "utf8") : null))
      const ours = (e) => Array.isArray(e?.hooks) && e.hooks.some((h) => typeof h?.command === "string" && h.command.includes("--pre-tool"))
      const fresh = runCli(["--install-hooks"], ihDir)
      const codexFirst = ihJson(ihDir, ihFiles[0])?.hooks?.PreToolUse?.[0]
      const devinFirst = ihJson(ihDir, ihFiles[1])?.PreToolUse?.[0]
      const vscodeFirst = ihJson(ihDir, ihFiles[2])?.hooks?.PreToolUse?.[0]
      check(
        "install-hooks-fresh: три файла с верной структурой [exit 0]",
        fresh.status === 0 &&
          codexFirst?.matcher === "Write|Edit|MultiEdit|write_file|replace|apply_patch" &&
          codexFirst.hooks[0].command.includes("--pre-tool") &&
          devinFirst !== undefined &&
          devinFirst !== null &&
          !("matcher" in devinFirst) &&
          devinFirst.hooks[0].command.includes("--pre-tool") &&
          vscodeFirst?.type === "command" &&
          vscodeFirst.timeoutSec === 30 &&
          ihJson(ihDir, ihFiles[2])?.version === 1 &&
          !("matcher" in vscodeFirst) &&
          ihJson(ihDir, ihFiles[2])?.hooks?.preToolUse === undefined,
        `exit ${fresh.status}: ${fresh.out.slice(0, 200)}`,
      )
      runCli(["--install-hooks"], ihDir)
      const after2 = ihBytes(ihDir)
      const codexList2 = ihJson(ihDir, ihFiles[0])?.hooks?.PreToolUse ?? []
      const devinList2 = ihJson(ihDir, ihFiles[1])?.PreToolUse ?? []
      const third = runCli(["--install-hooks"], ihDir)
      const after3 = ihBytes(ihDir)
      check(
        "install-hooks-idempotent: одна запись, байты стабильны между запусками",
        third.status === 0 &&
          codexList2.filter(ours).length === 1 &&
          devinList2.filter(ours).length === 1 &&
          after2.every((s, i) => s !== null && s === after3[i]),
        `exit ${third.status}`,
      )
      const rfFile = join(ihDir, ihFiles[0])
      if (existsSync(rfFile)) {
        const stale = JSON.parse(readFileSync(rfFile, "utf8"))
        stale.hooks.PreToolUse[0].hooks[0].command = 'node "/old/stop-ai-slop/skill/scripts/scan.mjs" --pre-tool'
        writeFileSync(rfFile, JSON.stringify(stale, null, 2) + "\n")
      }
      const rf = runCli(["--install-hooks"], ihDir)
      const rfList = ihJson(ihDir, ihFiles[0])?.hooks?.PreToolUse ?? []
      check(
        "install-hooks-preserve-path: неподтверждённый command сохранён",
        rf.status === 0 && rfList.length === 1 && JSON.stringify(rfList).includes("/old/stop-ai-slop/"),
        `exit ${rf.status}: ${JSON.stringify(rfList).slice(0, 200)}`,
      )
      mkdirSync(join(mpDir, ".codex"), { recursive: true })
      const foreign = { matcher: "Bash", hooks: [{ type: "command", command: "my-own-check.sh" }] }
      writeFileSync(join(mpDir, ".codex", "hooks.json"), JSON.stringify({ hooks: { PreToolUse: [foreign] } }, null, 2) + "\n")
      const mp = runCli(["--install-hooks"], mpDir)
      const mpList = ihJson(mpDir, ihFiles[0])?.hooks?.PreToolUse ?? []
      check(
        "install-hooks-merge-preserve: чужая запись сохранена, наша добавлена",
        mp.status === 0 &&
          mpList.length === 2 &&
          JSON.stringify(mpList[0]) === JSON.stringify(foreign) &&
          mpList[1]?.matcher === "Write|Edit|MultiEdit|write_file|replace|apply_patch",
        `exit ${mp.status}: ${mp.out.slice(0, 200)}`,
      )
      mkdirSync(join(bjDir, ".devin"), { recursive: true })
      writeFileSync(join(bjDir, ".devin", "hooks.v1.json"), "{ not json")
      const bj = runCli(["--install-hooks"], bjDir)
      check(
        "install-hooks-broken-json: битый JSON пропущен без затирания [exit 0]",
        bj.status === 0 &&
          readFileSync(join(bjDir, ".devin", "hooks.v1.json"), "utf8") === "{ not json" &&
          bj.out.includes("hooks.v1.json") &&
          bj.out.includes("не JSON"),
        `exit ${bj.status}: ${bj.out.slice(0, 200)}`,
      )
      mkdirSync(join(faDir, ".codex"), { recursive: true })
      const faPlanted = '[{"matcher":"Bash","hooks":[{"type":"command","command":"foreign.sh"}]}]\n'
      writeFileSync(join(faDir, ".codex", "hooks.json"), faPlanted)
      const fa = runCli(["--install-hooks"], faDir)
      check(
        "install-hooks-foreign-array-preserve: чужой массив в hooks.json не затёрт [exit 0]",
        fa.status === 0 &&
          readFileSync(join(faDir, ".codex", "hooks.json"), "utf8") === faPlanted &&
          fa.out.includes(".codex/hooks.json") &&
          fa.out.includes("не объект"),
        `exit ${fa.status}: ${fa.out.slice(0, 200)}`,
      )
      mkdirSync(join(voDir, ".github", "hooks"), { recursive: true })
      writeFileSync(join(voDir, ".github", "hooks", "stop-ai-slop.json"), "{}")
      const vo = runCli(["--install-hooks"], voDir)
      check(
        "install-hooks-vscode-conflict: непонятный файл сохранён",
        vo.status === 0 && readFileSync(join(voDir, ihFiles[2]), "utf8") === "{}" && vo.out.includes("чужой или изменённый"),
        `exit ${vo.status}: ${vo.out.slice(0, 200)}`,
      )
      const ihHelp = runCli(["--help"], dir)
      const ihBogus = runCli(["--definitely-not-a-flag"], dir)
      check(
        "install-hooks-help: --help упоминает --install-hooks, неизвестный флаг [exit 2]",
        ihHelp.status === 0 && ihHelp.out.includes("--install-hooks") && ihBogus.status === 2,
        `help exit ${ihHelp.status}; bogus exit ${ihBogus.status}`,
      )
    } finally {
      rmSync(ihDir, { recursive: true, force: true })
      rmSync(mpDir, { recursive: true, force: true })
      rmSync(bjDir, { recursive: true, force: true })
      rmSync(faDir, { recursive: true, force: true })
      rmSync(voDir, { recursive: true, force: true })
    }
    const irDir = mkdtempSync(join(tmpdir(), "slop-gate-install-rules-"))
    const irForeignDir = mkdtempSync(join(tmpdir(), "slop-gate-rules-foreign-"))
    const irAppendDir = mkdtempSync(join(tmpdir(), "slop-gate-rules-append-"))
    const irCreateDir = mkdtempSync(join(tmpdir(), "slop-gate-rules-create-"))
    try {
      const irFiles = [".cursor/rules/stop-ai-slop.mdc", ".windsurfrules", "CONVENTIONS.md", ".clinerules", ".devin/rules/stop-ai-slop.md", ".github/copilot-instructions.md"]
      const irText = (base, rel) => {
        try {
          return readFileSync(join(base, rel), "utf8")
        } catch {
          return null
        }
      }
      const irStr = (base, rel) => irText(base, rel) ?? ""
      const irAll = (base) => irFiles.map((f) => irText(base, f))
      const irFirstLine = (s) => s.split("\n")[0]
      const blockOpen = "<!-- >>> stop-ai-slop >>> -->"
      const blockClose = "<!-- <<< stop-ai-slop <<< -->"
      const irFresh = runCli(["--install-rules"], irDir)
      const mdc = irStr(irDir, irFiles[0])
      const copilotFresh = irStr(irDir, ".github/copilot-instructions.md")
      check(
        "install-rules-fresh: шесть файлов созданы с верными маркерами [exit 0]",
        irFresh.status === 0 &&
          irAll(irDir).every((s) => s !== null) &&
          mdc.startsWith("---\n") &&
          mdc.includes("alwaysApply: true") &&
          mdc.includes('globs: "**/*"') &&
          irFirstLine(irStr(irDir, ".windsurfrules")) === "# stop-ai-slop generated rules" &&
          irFirstLine(irStr(irDir, ".clinerules")) === "# stop-ai-slop generated rules" &&
          irFirstLine(irStr(irDir, "CONVENTIONS.md")) === "Generated by stop-ai-slop" &&
          irFirstLine(irStr(irDir, ".devin/rules/stop-ai-slop.md")) === "Generated by stop-ai-slop" &&
          copilotFresh.includes(blockOpen) &&
          copilotFresh.includes(blockClose),
        `exit ${irFresh.status}: ${irFresh.out.slice(0, 200)}`,
      )
      const clineLines = irStr(irDir, ".clinerules").split("\n")
      check(
        "install-rules-content-from-rules: тело генерируется из RULES (id + severity), не захардкожено",
        ["multi-line-comment", "changelog-marker", "vend/generic-todo"].every((id) => {
          const line = clineLines.find((l) => l.includes(`\`${id}\``))
          return line !== undefined && line.includes(`(${RULE_BY_ID.get(id)?.severity})`)
        }),
        clineLines.slice(0, 3).join(" | "),
      )
      runCli(["--install-rules"], irDir)
      const irAfter2 = irAll(irDir)
      const irThird = runCli(["--install-rules"], irDir)
      const irAfter3 = irAll(irDir)
      check(
        "install-rules-idempotent: байты стабильны между запусками, блок copilot ровно один",
        irThird.status === 0 &&
          irAfter2.every((s, i) => s !== null && s === irAfter3[i]) &&
          irStr(irDir, ".github/copilot-instructions.md").split(blockOpen).length - 1 === 1,
        `exit ${irThird.status}`,
      )
      writeFileSync(join(irForeignDir, ".windsurfrules"), "my own rules\n")
      writeFileSync(join(irForeignDir, "CONVENTIONS.md"), "# Team conventions\n")
      const irForeign = runCli(["--install-rules"], irForeignDir)
      const irForeignLines = irForeign.out.split("\n")
      check(
        "install-rules-foreign-preserve: чужие файлы без маркера не тронуты",
        irForeign.status === 0 &&
          irText(irForeignDir, ".windsurfrules") === "my own rules\n" &&
          irText(irForeignDir, "CONVENTIONS.md") === "# Team conventions\n" &&
          [".windsurfrules", "CONVENTIONS.md"].every((rel) => irForeignLines.some((l) => l.includes(rel) && l.includes("пропущен"))) &&
          [irFiles[0], ".clinerules", irFiles[4], irFiles[5]].every((f) => irText(irForeignDir, f) !== null),
        `exit ${irForeign.status}: ${irForeign.out.slice(0, 200)}`,
      )
      writeFileSync(join(irForeignDir, ".clinerules"), "# stop-ai-slop generated rules\nOLD BODY\n")
      const irMarker = runCli(["--install-rules"], irForeignDir)
      const clinePreserved = irStr(irForeignDir, ".clinerules")
      check(
        "install-rules-marker-preserve: изменённый файл с маркером сохранён",
        irMarker.status === 0 && clinePreserved === "# stop-ai-slop generated rules\nOLD BODY\n" && irMarker.out.includes(".clinerules — пропущен"),
        `exit ${irMarker.status}`,
      )
      mkdirSync(join(irAppendDir, ".github"), { recursive: true })
      writeFileSync(join(irAppendDir, ".github", "copilot-instructions.md"), "# Our guide\nDo things.\n")
      const irAppend = runCli(["--install-rules"], irAppendDir)
      const copilotAppended = irStr(irAppendDir, ".github/copilot-instructions.md")
      runCli(["--install-rules"], irAppendDir)
      const copilotRerun = irStr(irAppendDir, ".github/copilot-instructions.md")
      check(
        "install-rules-copilot-append: чужой текст сохранён, блок добавлен и не дублируется",
        irAppend.status === 0 &&
          copilotAppended.startsWith("# Our guide") &&
          copilotAppended.includes("Do things.") &&
          copilotAppended.includes(blockOpen) &&
          copilotRerun.split(blockOpen).length - 1 === 1,
        `exit ${irAppend.status}`,
      )
      const irCreate = runCli(["--install-rules"], irCreateDir)
      const copilotCreated = irStr(irCreateDir, ".github/copilot-instructions.md")
      check(
        "install-rules-copilot-create: файл создан только с нашим блоком",
        irCreate.status === 0 && copilotCreated.startsWith(blockOpen) && copilotCreated.includes(blockClose),
        `exit ${irCreate.status}`,
      )
      const irHelp = runCli(["--help"], dir)
      const irBogus = runCli(["--definitely-not-a-flag"], dir)
      check(
        "install-rules-help: --help упоминает --install-rules, неизвестный флаг [exit 2]",
        irHelp.status === 0 && irHelp.out.includes("--install-rules") && irBogus.status === 2,
        `help exit ${irHelp.status}; bogus exit ${irBogus.status}`,
      )
      const irScan = runCli(["scan", "."], irDir)
      check(
        "install-rules-scan-safe: сгенерированные файлы проходят собственный сканер [exit 0]",
        irScan.status === 0 && irAll(irDir).every((s) => s !== null),
        `exit ${irScan.status}: ${irScan.out.slice(0, 300)}`,
      )
    } finally {
      rmSync(irDir, { recursive: true, force: true })
      rmSync(irForeignDir, { recursive: true, force: true })
      rmSync(irAppendDir, { recursive: true, force: true })
      rmSync(irCreateDir, { recursive: true, force: true })
    }
    const rotatePath = join(dir, "rotate.jsonl")
    writeFileSync(
      rotatePath,
      Array.from({ length: 10000 }, (_, i) =>
        JSON.stringify({ ts: "2026-01-01T00:00:00.000Z", verdict: "passed", tool: "write", filePath: `f${i}.ts` }) + "\n",
      ).join(""),
    )
    appendAudit({ verdict: "passed", tool: "write", filePath: "r.ts" }, rotatePath)
    const rotated = readFileSync(rotatePath, "utf8").split(/\r?\n/).filter((l) => l.trim() !== "")
    check(
      "audit: лог ротируется при превышении 512KB",
      statSync(rotatePath).size < 512 * 1024 && rotated[rotated.length - 1].includes("r.ts"),
      `размер: ${statSync(rotatePath).size}`,
    )
}
