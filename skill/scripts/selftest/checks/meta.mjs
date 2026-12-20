import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { checkDrift } from "../../src/drift/checks.mjs"
import { checkMetaArtifacts, checkMetaArtifactText, metaArtifactKind } from "../../src/layers/meta/checks.mjs"

export default async function ({ check, runCli, selfRoot }) {
  const work = mkdtempSync(join(tmpdir(), "slop-gate-meta-"))
  const scenario = (name, files, opts = {}) => {
    const dir = join(work, name)
    mkdirSync(dir, { recursive: true })
    for (const [rel, content] of Object.entries(files)) {
      const abs = join(dir, rel)
      mkdirSync(join(abs, ".."), { recursive: true })
      writeFileSync(abs, content)
    }
    return checkMetaArtifacts(["."], dir, opts)
  }
  const rulesOf = (findings) => findings.map((f) => `${f.rule}@${f.rel}:${f.lineNo}`)
  try {
    check(
      "meta-kind: маршрутизация путей",
      metaArtifactKind(".gitmessage") === "commit" &&
        metaArtifactKind("commit.template") === "commit" &&
        metaArtifactKind(".github/pull_request_template.md") === "pr" &&
        metaArtifactKind(".gitlab/merge_request_templates/x.md") === "pr" &&
        metaArtifactKind("CHANGELOG.md") === "changelog" &&
        metaArtifactKind("packages/a/HISTORY.txt") === "changelog" &&
        metaArtifactKind("README.md") === null &&
        metaArtifactKind("docs/guide.md") === null,
    )

    const commitSlop = scenario("commit-slop", {
      ".gitmessage": "This commit adds a comprehensive, robust, seamless overhaul.\n- ✨ feat: parser\n# Please enter the commit message\n",
    })
    check(
      "meta/commit-opener + meta/emoji-bullet на .gitmessage",
      commitSlop.some((f) => f.rule === "meta/commit-opener" && f.severity === "advisory") &&
        commitSlop.some((f) => f.rule === "meta/emoji-bullet"),
      rulesOf(commitSlop).join(" | "),
    )
    check(
      "meta: #-комментарии git-шаблона не проверяются",
      !commitSlop.some((f) => f.lineNo === 3),
      rulesOf(commitSlop).join(" | "),
    )

    const commitClean = scenario("commit-clean", {
      ".gitmessage": "fix(parser): reject empty frames\n\nVendor sends zero-length payloads after reconnect.\n# Please enter the commit message\n",
    })
    check("meta: чистый conventional commit без находок", commitClean.length === 0, rulesOf(commitClean).join(" | "))

    const prSlop = scenario("pr-slop", {
      ".github/pull_request_template.md": "## Summary\n[Describe your changes here]\n- [ ] tests pass\n",
    })
    check(
      "meta/template-placeholder на PR-шаблоне, чекбоксы не флагаются",
      prSlop.some((f) => f.rule === "meta/template-placeholder" && f.lineNo === 2) &&
        !prSlop.some((f) => f.lineNo === 3),
      rulesOf(prSlop).join(" | "),
    )

    const changelog = scenario("changelog", {
      "CHANGELOG.md": "# Changelog\n## 1.0.0\n- various improvements and bug fixes\n- N/A\n- fix(parser): reject empty frames, 40% faster\n",
    })
    check(
      "meta/generic-entry: various improvements + N/A",
      changelog.filter((f) => f.rule === "meta/generic-entry").length === 2,
      rulesOf(changelog).join(" | "),
    )

    const aiSig = scenario("ai-sig", {
      "CHANGELOG.md": "## 1.0.0\n- seamless integration with the vendor API\n- robust error handling throughout\n- comprehensive test coverage\n",
    })
    check(
      "meta/ai-signature: 3 канон-слова на 3 строках → advisory",
      aiSig.some((f) => f.rule === "meta/ai-signature" && f.severity === "advisory"),
      rulesOf(aiSig).join(" | "),
    )

    const aiSingle = scenario("ai-single", {
      "CHANGELOG.md": "## 1.0.0\n- new rule vend/ai-vocab-density: delve, pivotal, tapestry, intricate tokens\n",
    })
    check(
      "meta/ai-signature: список терминов в одной строке не флагается",
      !aiSingle.some((f) => f.rule === "meta/ai-signature"),
      rulesOf(aiSingle).join(" | "),
    )

    const ru = scenario("ru", {
      "CHANGELOG.md": "## 1.0.0\n- различные улучшения и исправления\n",
      ".gitmessage": "Этот коммит добавляет новую обработку.\n",
    })
    check(
      "meta: RU-формулировки (generic-entry + commit-opener)",
      ru.some((f) => f.rule === "meta/generic-entry") && ru.some((f) => f.rule === "meta/commit-opener" && f.rel === ".gitmessage"),
      rulesOf(ru).join(" | "),
    )

    const custom = scenario("custom", {
      "docs/release-notes.txt": "This commit adds stuff\n- various improvements\n",
      "docs/guide.md": "This commit adds stuff and various improvements here too\n",
    }, { metaArtifactPaths: ["docs/*.txt"] })
    check(
      "metaArtifactPaths: кастомный glob включает файл, обычный .md игнорируется",
      custom.some((f) => f.rel === "docs/release-notes.txt") && !custom.some((f) => f.rel === "docs/guide.md"),
      rulesOf(custom).join(" | "),
    )

    const ignored = scenario("ignored", {
      "README.md": "This commit adds a comprehensive seamless robust overhaul.\n- various improvements\n",
    })
    check("meta: произвольный markdown не попадает под слой", ignored.length === 0, rulesOf(ignored).join(" | "))

    const cot = scenario("cot-leak", {
      ".gitmessage":
        "fix parser\n\nLet me think through this change first.\nWait, that approach breaks framing.\nFirst, I'll analyze the byte stream.\nСначала я проанализирую протокол.\n",
    })
    check(
      "meta/cot-leak: EN first-person рассуждение + self-correction + RU-форма",
      cot.filter((f) => f.rule === "meta/cot-leak").length === 4,
      rulesOf(cot).join(" | "),
    )
    const cotNeg = scenario("cot-neg", {
      ".gitmessage":
        "fix(parser): reject empty frames\n\nVendor sends zero-length payloads after reconnect, so the framer must resync.\nLet me know if the migration note needs expanding.\nAnalysis of the failure mode is in the issue tracker.\n",
    })
    check(
      "meta/cot-leak neg: «let me know»/существительное analysis/предметное тело не флагаются",
      !cotNeg.some((f) => f.rule === "meta/cot-leak"),
      rulesOf(cotNeg).join(" | "),
    )
    const cotQuote = scenario("cot-quote", {
      ".gitmessage": 'fix parser\n\nThe agent wrote "Let me think through this" into the body, amusing.\n',
    })
    check(
      "meta/cot-leak neg: цитата в кавычках маскируется",
      !cotQuote.some((f) => f.rule === "meta/cot-leak"),
      rulesOf(cotQuote).join(" | "),
    )

    const claims = scenario("test-claims", {
      ".gitmessage": "feat: widget\n\nTests: all passing ✓\n✅ tests pass\nТесты: все пройдены\n",
    })
    check(
      "meta/test-claims: шаблонные статусы EN+RU флагаются построчно",
      claims.filter((f) => f.rule === "meta/test-claims").length === 3,
      rulesOf(claims).join(" | "),
    )
    const boxes = scenario("test-boxes", {
      ".github/pull_request_template.md": "## Test plan\n- [x] Tests pass\n- [x] Lint passes\n- [ ] performance benchmarked\n",
    })
    check(
      "meta/test-claims: 2+ отмеченных generic-чекбокса — сигнал, неотмеченный чист",
      boxes.some((f) => f.rule === "meta/test-claims") && !boxes.some((f) => f.lineNo === 4 && f.rule === "meta/test-claims"),
      rulesOf(boxes).join(" | "),
    )
    const claimsNeg = scenario("claims-neg", {
      ".gitmessage":
        "feat: widget\n\nVerified: node scan.mjs --self-test — 0 FAIL.\nTests for the framer live in tests/oracle, one is still flaky.\n- [x] review comments addressed\n",
    })
    check(
      "meta/test-claims neg: evidence-команда, проза про тесты и одиночный специфичный чекбокс не флагаются",
      !claimsNeg.some((f) => f.rule === "meta/test-claims"),
      rulesOf(claimsNeg).join(" | "),
    )
    const claimsWild = scenario("claims-wild", {
      ".gitmessage":
        "feat: monitor\n\n✅ cmd/astral: all tests pass\n✅ internal/analyzer: all tests pass\n- All tests PASSED (12/12)\n* AccessPassV2/stateMachine.ts ✅ 8/8 tests pass\nBurnCloud-Tests: ✅ PASS (1044 passed, 0 failed)\n",
    })
    check(
      "meta/test-claims: wild-формы (emoji-серия из 4 строк агрегируется в одну находку на первой, bullet-claim построчно)",
      claimsWild.filter((f) => f.rule === "meta/test-claims").length === 2 &&
        claimsWild.some((f) => f.rule === "meta/test-claims" && f.lineNo === 3) &&
        claimsWild.some((f) => f.rule === "meta/test-claims" && f.lineNo === 5),
      rulesOf(claimsWild).join(" | "),
    )
    const claimsWildNeg = scenario("claims-wild-neg", {
      ".gitmessage": "fix: parser tests\n\n✅ addressed review comments on the parser tests\nThe migration passes review.\n",
    })
    check(
      "meta/test-claims neg: emoji без pass-слова и pass без emoji/test-слова не флагаются",
      !claimsWildNeg.some((f) => f.rule === "meta/test-claims"),
      rulesOf(claimsWildNeg).join(" | "),
    )

    const retell = scenario("retell", {
      ".gitmessage":
        "feat: stream decoding\n\n- src/parser/frame.ts: added stream decoding\n- src/parser/index.ts: updated exports\n- src/runtime/cli.ts: wired the new flag\n",
    })
    check(
      "meta/files-changed-retelling: 3 буллета «путь: описание» — одна находка на первой строке серии",
      retell.some((f) => f.rule === "meta/files-changed-retelling" && f.lineNo === 3) &&
        retell.filter((f) => f.rule === "meta/files-changed-retelling").length === 1,
      rulesOf(retell).join(" | "),
    )
    const retellNeg = scenario("retell-neg", {
      ".gitmessage":
        "feat: stream decoding\n\nThe parser is rewritten to stream decoding because vendor payloads arrive fragmented.\n- src/parser/frame.ts\n- tests/oracle/v2-meta.json\n",
    })
    check(
      "meta/files-changed-retelling neg: мотивационная проза + bare-пути без описаний не флагаются",
      !retellNeg.some((f) => f.rule === "meta/files-changed-retelling"),
      rulesOf(retellNeg).join(" | "),
    )
    const retellTwo = scenario("retell-two", {
      ".gitmessage": "feat: x\n\n- src/a.ts: added validation\n- src/b.ts: updated caller\n",
    })
    check(
      "meta/files-changed-retelling neg: серия из двух буллетов ниже порога",
      !retellTwo.some((f) => f.rule === "meta/files-changed-retelling"),
      rulesOf(retellTwo).join(" | "),
    )
    const changelogClean = scenario("changelog-meta-clean", {
      "CHANGELOG.md":
        "## 1.0.0\n\n- src/parser/frame.ts: added stream decoding\n- src/parser/index.ts: updated exports\n- src/runtime/cli.ts: wired flag\n- Tests: all passing\n- Let me think through this\n",
    })
    check(
      "meta p8.4: changelog-kind не проверяется новыми правилами (commit/pr-only поверхность)",
      !changelogClean.some((f) => f.rule === "meta/cot-leak" || f.rule === "meta/test-claims" || f.rule === "meta/files-changed-retelling"),
      rulesOf(changelogClean).join(" | "),
    )

    const grammarFp = scenario("claims-grammar-fp", {
      ".gitmessage":
        "test: pass args to test-ci\n\ntest: pass options to the harness\n✅ test(): pass options\n✅ test: pass fixture paths\nTests: passport integration\n",
    })
    check(
      "meta/test-claims neg: imperative «test: pass X», gitmoji ✅ test()-forms и «Tests: passport» не флагаются",
      !grammarFp.some((f) => f.rule === "meta/test-claims"),
      rulesOf(grammarFp).join(" | "),
    )
    const evidenceOrder = scenario("claims-evidence-order", {
      ".gitmessage":
        "feat: widget\n\nTests: passing — pytest (42 passed)\npytest -k framer: tests pass\nTests: all passing ✓ — npm test\n",
    })
    check(
      "meta/test-claims neg: runner/команда в любой позиции строки — evidence, не флагается",
      !evidenceOrder.some((f) => f.rule === "meta/test-claims"),
      rulesOf(evidenceOrder).join(" | "),
    )
    const workBoxes = scenario("claims-work-boxes", {
      ".github/pull_request_template.md": "## Test plan\n- [x] tests added\n- [x] tests written\n- [x] tests updated\n",
    })
    check(
      "meta/test-claims neg: work-performed чекбоксы (added/written/updated) вне scope",
      !workBoxes.some((f) => f.rule === "meta/test-claims"),
      rulesOf(workBoxes).join(" | "),
    )
    const claimsTrailing = scenario("claims-trailing", {
      ".gitmessage": "feat: widget\n\n- tests pass fixtures to the runner\nTests: passing is the goal here\n",
    })
    check(
      "meta/test-claims neg: статусное слово не закрывает payload — не флагается",
      !claimsTrailing.some((f) => f.rule === "meta/test-claims"),
      rulesOf(claimsTrailing).join(" | "),
    )

    const cotReflNeg = scenario("cot-ru-reflexive", {
      ".gitmessage": "fix parser\n\nСначала я проверюсь.\nДавайте подумаемся над этим.\n",
    })
    check(
      "meta/cot-leak neg: RU возвратные формы «проверюсь»/«подумаемся» не флагаются",
      !cotReflNeg.some((f) => f.rule === "meta/cot-leak"),
      rulesOf(cotReflNeg).join(" | "),
    )
    const cotQuoteForms = scenario("cot-quote-forms", {
      ".gitmessage":
        "fix parser\n\n> Let me think through this.\nThe agent wrote “Let me think through this” verbatim.\nTranscript:\n\"Let me think through this.\nWait, that breaks.\nEnd.\"\n",
    })
    check(
      "meta/cot-leak neg: blockquote, curly quotes и многострочная прямая цитата маскируются",
      !cotQuoteForms.some((f) => f.rule === "meta/cot-leak"),
      rulesOf(cotQuoteForms).join(" | "),
    )

    const gnuChangelog = scenario("retell-gnu", {
      ".gitmessage":
        "gcc: fix PR target/87600\n\n\t* gcc.dg/pr87600.h: New file.\n\t* gcc.dg/pr87601.h: New file.\n\t* gcc.dg/pr87602.h: New file.\n",
    })
    check(
      "meta/files-changed-retelling neg: GNU ChangeLog asterisk-буллеты вне детекции",
      !gnuChangelog.some((f) => f.rule === "meta/files-changed-retelling"),
      rulesOf(gnuChangelog).join(" | "),
    )
    const diagnostic = scenario("retell-diagnostic", {
      ".gitmessage":
        "fix warnings\n\n- src/foo/bar.c:12: warning: unused variable\n- src/foo/baz.c:30: warning: shadowed decl\n- src/foo/qux.c:44: error: missing semicolon\n",
    })
    check(
      "meta/files-changed-retelling neg: диагностика компилятора «file.c:12:» — evidence",
      !diagnostic.some((f) => f.rule === "meta/files-changed-retelling"),
      rulesOf(diagnostic).join(" | "),
    )
    const scattered = scenario("retell-scattered", {
      ".gitmessage":
        "feat: x\n\n- src/a/b.ts: added validation\nProse paragraph breaking the run.\n- src/c/d.ts: updated caller\n- src/e/f.ts: wired flag\n",
    })
    check(
      "meta/files-changed-retelling neg: проза разрывает связную серию — глобальный счётчик убран",
      !scattered.some((f) => f.rule === "meta/files-changed-retelling"),
      rulesOf(scattered).join(" | "),
    )
    const looseList = scenario("retell-loose-list", {
      ".gitmessage": "feat: x\n\n- src/a/b.ts: added validation\n\n- src/c/d.ts: updated caller\n\n- src/e/f.ts: wired flag\n",
    })
    check(
      "meta/files-changed-retelling: пустые строки не разрывают серию (loose-list tolerance)",
      looseList.some((f) => f.rule === "meta/files-changed-retelling"),
      rulesOf(looseList).join(" | "),
    )
    const migration = scenario("retell-migration", {
      ".gitmessage":
        "feat: config v2\n\nMigration notes:\n- config/a/b.yaml: rename key x to y\n- config/c/d.yaml: drop key z\n- config/e/f.yaml: move key w\n",
    })
    check(
      "meta/files-changed-retelling neg: migration-секция с пофайловыми инструкциями не флагается",
      !migration.some((f) => f.rule === "meta/files-changed-retelling"),
      rulesOf(migration).join(" | "),
    )
    const twoRuns = scenario("retell-two-runs", {
      ".gitmessage":
        "feat: x\n\n- src/a/b.ts: added validation\n- src/c/d.ts: updated caller\n- src/e/f.ts: wired flag\nProse break.\n- src/g/h.ts: added more\n- src/i/j.ts: updated more\n- src/k/l.ts: wired more\n",
    })
    check(
      "meta/files-changed-retelling: две связные серии дают две находки на стартах серий",
      twoRuns.filter((f) => f.rule === "meta/files-changed-retelling").length === 2 &&
        twoRuns.some((f) => f.rule === "meta/files-changed-retelling" && f.lineNo === 3) &&
        twoRuns.some((f) => f.rule === "meta/files-changed-retelling" && f.lineNo === 7),
      rulesOf(twoRuns).join(" | "),
    )

    const gitmojiImperative = scenario("claims-gitmoji-imperative", {
      ".gitmessage": "fix: widget\n\n✅ Make tests pass\n✅ make tests pass\n✅ fix: make tests pass\n✅ Make sure tests pass\n✅ ensure that tests pass\n",
    })
    check(
      "meta/test-claims neg: gitmoji imperative work-statements («make tests pass») не флагаются",
      !gitmojiImperative.some((f) => f.rule === "meta/test-claims"),
      rulesOf(gitmojiImperative).join(" | "),
    )

    const quoteAttackText = [
      "fix parser",
      "",
      "Run grep '\\\"' file",
      "The board is 2\" wide and 3\" deep",
      "Run `grep '\\\"' file` here",
      "```",
      "\"",
      "```",
      "Let me think through this",
    ].join("\n")
    const quoteAttack = scenario("quote-attack", { ".gitmessage": quoteAttackText })
    check(
      "meta quote-state: escaped/inch/inline-code/fenced quotes не открывают phantom quotation",
      quoteAttack.filter((f) => f.rule === "meta/cot-leak").length === 1 && quoteAttack.some((f) => f.rule === "meta/cot-leak" && f.lineNo === 9),
      rulesOf(quoteAttack).join(" | "),
    )

    const quoteClosingTail = scenario("quote-closing-tail", {
      ".gitmessage":
        "fix parser\n\nTranscript:\n\"Let me think through this.\nWait, that breaks.\nEnd.\" After the quote, let me think through this.\n",
    })
    check(
      "meta quote-state: author-voice tail после закрывающей кавычки на той же строке не маскируется",
      quoteClosingTail.filter((f) => f.rule === "meta/cot-leak").length === 1 &&
        quoteClosingTail.some((f) => f.rule === "meta/cot-leak" && f.lineNo === 6),
      rulesOf(quoteClosingTail).join(" | "),
    )

    const quoteUniform = scenario("quote-uniform", {
      ".gitmessage": "fix parser\n\n\"various improvements\nand assorted fixes\"\n> various improvements\n",
    })
    check(
      "meta quote-state: старые meta rules используют тот же multi-line quotation mask",
      !quoteUniform.some((f) => f.rule === "meta/generic-entry"),
      rulesOf(quoteUniform).join(" | "),
    )

    const quoteUnmatchedEof = scenario("quote-unmatched-eof", {
      ".gitmessage": "fix parser\n\nlog tail: \"truncated paste\n\nLet me think through this\n",
    })
    check(
      "meta quote-state: незакрытая кавычка деградирует — EOF/break suppression не маскирует остаток артефакта",
      quoteUnmatchedEof.some((f) => f.rule === "meta/cot-leak" && f.lineNo === 5),
      rulesOf(quoteUnmatchedEof).join(" | "),
    )
    const quoteMultipara = scenario("quote-multipara", {
      ".gitmessage":
        "fix parser\n\nTranscript:\n\"Let me think through this.\n\n\"Wait, that breaks framing.\n\n\"Final paragraph.\"\n\nLet me think through this\n",
    })
    check(
      "meta quote-state: continuation-opening convention — абзацы цитаты с повторным открытием маскируются, author voice после финального закрытия виден",
      quoteMultipara.filter((f) => f.rule === "meta/cot-leak").length === 1 &&
        quoteMultipara.some((f) => f.rule === "meta/cot-leak" && f.lineNo === 10),
      rulesOf(quoteMultipara).join(" | "),
    )
    const mixedAmplifier = scenario("quote-mixed-amplifier", {
      ".gitmessage": "fix parser\n\n\"Let me think through this”\n",
    })
    check(
      "meta quote-state: mixed straight-open/curly-close не подавляет строку",
      mixedAmplifier.some((f) => f.rule === "meta/cot-leak"),
      rulesOf(mixedAmplifier).join(" | "),
    )

    const htmlHint = scenario("placeholder-html-hint", {
      ".github/pull_request_template.md":
        "## Summary\n<!-- [Describe your changes here] -->\n## Detail\n<!--\n[Describe your changes here]\n-->\n[Describe your changes here]\n",
    })
    check(
      "meta/template-placeholder: HTML-comment hints (single+multi-line) — инструкции автору, не плейсхолдеры; голый плейсхолдер флагается",
      htmlHint.filter((f) => f.rule === "meta/template-placeholder").length === 1 &&
        htmlHint.some((f) => f.rule === "meta/template-placeholder" && f.lineNo === 7),
      rulesOf(htmlHint).join(" | "),
    )

    const bracketForms = scenario("bracket-forms", {
      ".gitmessage": "fix parser\n\n[Let me think through this]\n[Let me think through this](https://example.com)\n",
    })
    check(
      "meta/cot-leak: голый bracket-span виден детектору, markdown-link форма маскируется",
      bracketForms.filter((f) => f.rule === "meta/cot-leak").length === 1 &&
        bracketForms.some((f) => f.rule === "meta/cot-leak" && f.lineNo === 3),
      rulesOf(bracketForms).join(" | "),
    )

    const asteriskMarkdown = scenario("retell-asterisk-markdown", {
      ".gitmessage": "feat: x\n\n* src/a/b.ts: added validation\n* src/c/d.ts: updated caller\n* src/e/f.ts: wired flag\n",
    })
    check(
      "meta/files-changed-retelling: неиндентированные markdown asterisk-буллеты снова в scope",
      asteriskMarkdown.some((f) => f.rule === "meta/files-changed-retelling"),
      rulesOf(asteriskMarkdown).join(" | "),
    )

    const prDir = join(work, "pr-body-wiring")
    mkdirSync(prDir, { recursive: true })
    writeFileSync(join(prDir, "body.txt"), "Let me think through this change first.\nTests: all passing ✓\n")
    const prBodyRun = runCli(["--prose", "--pr-body", "--input", "body.txt"], prDir)
    check(
      "meta pr-body wiring: --pr-body вызывает meta-проверки с kind=pr (cot-leak + test-claims)",
      prBodyRun.out.includes("meta/cot-leak") && prBodyRun.out.includes("meta/test-claims"),
      `exit ${prBodyRun.status}: ${prBodyRun.out.slice(0, 400)}`,
    )

    writeFileSync(join(prDir, ".gitmessage"), "✨ feat: widget\n\nLet me think through this change first.\n# ------------------------ >8 ------------------------\nTests: all passing ✓\n")
    const prOverrideRun = runCli(["--prose", "--pr-body", "--input", ".gitmessage"], prDir)
    check(
      "meta kind precedence: explicit --pr-body beats .gitmessage filename inference",
      prOverrideRun.out.includes("meta/cot-leak") && prOverrideRun.out.includes("meta/test-claims") && !prOverrideRun.out.includes("meta/emoji-bullet"),
      `exit ${prOverrideRun.status}: ${prOverrideRun.out.slice(0, 400)}`,
    )
    const commitOverrideRun = runCli(["--prose", "--commit-msg", "--input", ".gitmessage"], prDir)
    check(
      "meta kind precedence: explicit --commit-msg on the same bytes keeps commit-only rules",
      commitOverrideRun.out.includes("meta/emoji-bullet") && !commitOverrideRun.out.includes("meta/test-claims"),
      `exit ${commitOverrideRun.status}: ${commitOverrideRun.out.slice(0, 400)}`,
    )
    const bothModesRun = runCli(["--prose", "--pr-body", "--commit-msg", "--input", ".gitmessage"], prDir)
    check(
      "meta kind modes: --pr-body and --commit-msg mutually exclusive",
      bothModesRun.status === 2 && bothModesRun.out.includes("conflicting modes"),
      `exit ${bothModesRun.status}: ${bothModesRun.out.slice(0, 300)}`,
    )

    const cohortPath = join(selfRoot, "skill/scripts/selftest/fixtures/meta-recall-cohort.json")
    const cohort = JSON.parse(readFileSync(cohortPath, "utf8"))
    const cohortMisses = []
    for (const entry of cohort.entries) {
      const findings = checkMetaArtifactText("<commit-msg>", entry.message, { kind: "commit" })
      for (const [rule, expected] of Object.entries(entry.expect)) {
        const got = findings.some((f) => f.rule === rule)
        if (got !== expected) cohortMisses.push(`${entry.cohort} ${entry.repo}@${entry.sha.slice(0, 8)} ${rule} expected=${expected}`)
      }
    }
    check(
      `meta recall cohort: ${cohort.entries.length} frozen wild entries (hash+label pinned) reproduce expected verdicts`,
      cohortMisses.length === 0,
      cohortMisses.join(" | "),
    )

    const driftFindings = checkDrift(["."], selfRoot, {})
    check(
      "meta-dogfood: репозиторий имеет 0 meta/* находок в checkDrift",
      driftFindings.every((f) => !f.rule.startsWith("meta/")),
      driftFindings.filter((f) => f.rule.startsWith("meta/")).map((f) => `${f.rule} ${f.rel}:${f.lineNo}`).join(" | "),
    )
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
