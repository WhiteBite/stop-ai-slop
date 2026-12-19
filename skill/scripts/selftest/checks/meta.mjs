import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { checkDrift } from "../../src/drift/checks.mjs"
import { checkMetaArtifacts, metaArtifactKind } from "../../src/layers/meta/checks.mjs"

export default async function ({ check, selfRoot }) {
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
