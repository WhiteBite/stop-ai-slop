import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { checkContextFiles } from "../../src/context/checks.mjs"
import { checkDrift } from "../../src/drift/checks.mjs"

export default async function ({ check, selfRoot }) {
  const work = mkdtempSync(join(tmpdir(), "slop-gate-context-"))
  const scenario = (name, files) => {
    const dir = join(work, name)
    mkdirSync(dir, { recursive: true })
    for (const [rel, content] of Object.entries(files)) {
      const abs = join(dir, rel)
      mkdirSync(join(abs, ".."), { recursive: true })
      writeFileSync(abs, content)
    }
    return checkContextFiles(dir, {})
  }
  const rulesOf = (findings) => findings.map((f) => `${f.rule}@${f.rel}:${f.lineNo}`)
  try {
    const vague = scenario("vague", {
      "AGENTS.md": [
        "# Rules",
        "- Write clean code and follow best practices.",
        "- Use good judgment when needed.",
        "- Be careful with user data, use your best judgment.",
        "- Handle errors appropriately and act responsibly.",
        "- Run `npm test` before finishing.",
      ].join("\n"),
    })
    check(
      "context/vague-instruction: 4+ расплывчатых фразы EN → advisory",
      vague.some((f) => f.rule === "context/vague-instruction" && f.severity === "advisory"),
      rulesOf(vague).join(" | "),
    )

    const vagueRu = scenario("vague-ru", {
      "CLAUDE.md": [
        "# Правила",
        "- Пишите чистый код и следуйте лучшим практикам.",
        "- Действуйте по своему усмотрению при необходимости.",
        "- Будьте осторожны, используйте здравый смысл.",
        "- Запускайте `npm test` перед завершением.",
      ].join("\n"),
    })
    check(
      "context/vague-instruction: RU-фразы тоже считаются",
      vagueRu.some((f) => f.rule === "context/vague-instruction"),
      rulesOf(vagueRu).join(" | "),
    )

    const single = scenario("single-vague", {
      "AGENTS.md": "- Use good judgment.\n- Run `npm test`.\n",
    })
    check(
      "context/vague-instruction: одиночная фраза не флагается (density-gate)",
      !single.some((f) => f.rule === "context/vague-instruction"),
      rulesOf(single).join(" | "),
    )

    const budgetWarn = scenario("budget-warn", {
      "AGENTS.md": "- ordinary rule text with several normal words here\n".repeat(300) + "\nRun `npm test`.\n",
    })
    check(
      "context/token-budget: >2000 оценочных токенов → warning на always-on файле",
      budgetWarn.some((f) => f.rule === "context/token-budget" && f.severity === "warning"),
      rulesOf(budgetWarn).join(" | "),
    )

    const budgetSkill = scenario("budget-skill", {
      "skill/SKILL.md": "- ordinary rule text with several normal words here\n".repeat(900) + "\nRun `npm test`.\n",
    })
    check(
      "context/token-budget: SKILL.md (on-demand) не попадает под бюджет",
      !budgetSkill.some((f) => f.rule === "context/token-budget"),
      rulesOf(budgetSkill).join(" | "),
    )

    const emph = scenario("emphasis", {
      "CLAUDE.md":
        Array.from({ length: 60 }, (_, i) => `Ordinary instruction line ${i} with several normal words.`).join("\n") +
        "\nIMPORTANT: never commit secrets\nMUST keep the build green\nNEVER skip tests\nALWAYS verify\nRun `npm test`.\n",
    })
    check(
      "context/emphasis-inflation: >1.4/1000 слов → advisory",
      emph.some((f) => f.rule === "context/emphasis-inflation" && f.severity === "advisory"),
      rulesOf(emph).join(" | "),
    )

    const contra = scenario("contra", {
      "AGENTS.md": "- Use tabs for indentation.\n\n- Use spaces for indentation.\n\n- Run `npm test`.\n",
    })
    check(
      "context/contradiction: tabs vs spaces на разных строках → advisory",
      contra.some((f) => f.rule === "context/contradiction" && /indentation/.test(f.reason ?? "")),
      rulesOf(contra).join(" | "),
    )

    const contraSame = scenario("contra-same", {
      "AGENTS.md": "- Use tabs or spaces as you prefer.\n- Run `npm test`.\n",
    })
    check(
      "context/contradiction: «tabs or spaces» в одной строке не флагается",
      !contraSame.some((f) => f.rule === "context/contradiction"),
      rulesOf(contraSame).join(" | "),
    )

    const dead = scenario("dead", {
      "CLAUDE.md": "- Format all files with `prettier` before commit.\n- Run `npm test`.\n",
      ".prettierrc": "{}\n",
    })
    check(
      "context/dead-rule: prettier + .prettierrc → advisory",
      dead.some((f) => f.rule === "context/dead-rule" && /prettier/.test(f.reason ?? "")),
      rulesOf(dead).join(" | "),
    )

    const deadNeg = scenario("dead-neg", {
      "CLAUDE.md": "- Do not use `prettier` here, it is banned.\n- Run `npm test`.\n",
      ".prettierrc": "{}\n",
    })
    check(
      "context/dead-rule: отрицание («do not use prettier») не флагается",
      !deadNeg.some((f) => f.rule === "context/dead-rule"),
      rulesOf(deadNeg).join(" | "),
    )

    const noVerify = scenario("no-verify", {
      "AGENTS.md": "- Use tabs for indentation.\n- Write tests when asked.\n",
    })
    check(
      "context/missing-verification: нет ни одной команды проверки → advisory",
      noVerify.some((f) => f.rule === "context/missing-verification" && f.severity === "advisory"),
      rulesOf(noVerify).join(" | "),
    )

    const driftFindings = checkDrift(["."], selfRoot, {})
    check(
      "context-dogfood: репозиторий имеет 0 context/* находок в checkDrift",
      driftFindings.every((f) => !f.rule.startsWith("context/")),
      driftFindings.filter((f) => f.rule.startsWith("context/")).map((f) => `${f.rule} ${f.rel}:${f.lineNo}`).join(" | "),
    )
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
