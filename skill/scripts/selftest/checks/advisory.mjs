import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

export default async function ({ check, runCli }) {
  const work = mkdtempSync(join(tmpdir(), "slop-gate-advisory-"))
  try {
    const scenario = (name, files, config, args = ["scan", "."]) => {
      const dir = join(work, name)
      mkdirSync(dir, { recursive: true })
      for (const [rel, content] of Object.entries(files)) writeFileSync(join(dir, rel), content)
      if (config !== null) writeFileSync(join(dir, ".stop-ai-slop.yaml"), config)
      return runCli(args, dir)
    }

    const demoted = scenario(
      "demoted",
      { "a.ts": "// TODO fix the retry window\nconst x = 1\n" },
      "rules:\n  vend/generic-todo: advisory\n",
    )
    check(
      "advisory: warning→advisory remap репортится, exit 0",
      demoted.status === 0 && demoted.out.includes("a.ts:1 vend/generic-todo [advisory]"),
      `exit ${demoted.status}: ${demoted.out.slice(0, 300)}`,
    )

    const strict = scenario(
      "strict",
      { "b.ts": "// TODO fix the retry window\nconst x = 1\n" },
      "rules:\n  vend/generic-todo: advisory\n",
      ["scan", ".", "--strict"],
    )
    check(
      "advisory: --strict не валит гейт на advisory-находках [exit 0]",
      strict.status === 0 && strict.out.includes("[advisory]"),
      `exit ${strict.status}: ${strict.out.slice(0, 300)}`,
    )

    const errorDemoted = scenario(
      "error-demoted",
      { "c.ts": "const x = 1\n// первый\n// второй\nconst y = 2\n" },
      "rules:\n  multi-line-comment: advisory\n",
      ["scan", ".", "--strict"],
    )
    check(
      "advisory: error→advisory remap не блокирует даже под --strict [exit 0]",
      errorDemoted.status === 0 && errorDemoted.out.includes("multi-line-comment [advisory]"),
      `exit ${errorDemoted.status}: ${errorDemoted.out.slice(0, 300)}`,
    )

    const promoted = scenario(
      "promoted",
      { "d.ts": "// TODO fix the retry window\nconst x = 1\n" },
      "rules:\n  vend/generic-todo: error\n",
    )
    check(
      "advisory: remap warning→error по-прежнему валит гейт [exit 1]",
      promoted.status === 1 && promoted.out.includes("vend/generic-todo [error]"),
      `exit ${promoted.status}: ${promoted.out.slice(0, 300)}`,
    )

    const json = scenario(
      "json",
      { "e.ts": "// TODO fix the retry window\nconst x = 1\n" },
      "rules:\n  vend/generic-todo: advisory\n",
      ["scan", ".", "--format", "json"],
    )
    check(
      "advisory: rdjson мапит severity в INFO [exit 0]",
      json.status === 0 && json.out.includes('"severity":"INFO"') && json.out.includes('"severity":"INFO"'),
      `exit ${json.status}: ${json.out.slice(0, 300)}`,
    )

    const sarif = scenario(
      "sarif",
      { "f.ts": "// TODO fix the retry window\nconst x = 1\n" },
      "rules:\n  vend/generic-todo: advisory\n",
      ["scan", ".", "--format", "sarif"],
    )
    check(
      "advisory: SARIF мапит level в note [exit 0]",
      sarif.status === 0 && sarif.out.includes('"level": "note"'),
      `exit ${sarif.status}: ${sarif.out.slice(0, 300)}`,
    )

    const agent = scenario(
      "agent",
      { "g.ts": "// TODO fix the retry window\nconst x = 1\n" },
      "rules:\n  vend/generic-todo: advisory\n",
      ["scan", ".", "--format", "agent"],
    )
    check(
      "advisory: agent-формат помечает находку ADVISORY и не падает [exit 0]",
      agent.status === 0 && agent.out.includes("[WARN]") && agent.out.includes("ADVISORY [vend/generic-todo]"),
      `exit ${agent.status}: ${agent.out.slice(0, 300)}`,
    )

    const terse = scenario(
      "terse",
      { "h.ts": "// TODO fix the retry window\nconst x = 1\n" },
      "rules:\n  vend/generic-todo: advisory\n",
      ["scan", ".", "--format", "agent", "--terse"],
    )
    check(
      "advisory: terse agent считает advisory отдельным бакетом [exit 0]",
      terse.status === 0 && terse.out.includes("WARN 0E 0W 1A"),
      `exit ${terse.status}: ${terse.out.slice(0, 300)}`,
    )

    const annotations = scenario(
      "annotations",
      { "i.ts": "// TODO fix the retry window\nconst x = 1\n" },
      "rules:\n  vend/generic-todo: advisory\n",
      ["scan", ".", "--annotations"],
    )
    check(
      "advisory: GitHub-аннотация мапится в notice [exit 0]",
      annotations.status === 0 && annotations.out.includes("::notice file=i.ts,line=1::"),
      `exit ${annotations.status}: ${annotations.out.slice(0, 300)}`,
    )
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
