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
