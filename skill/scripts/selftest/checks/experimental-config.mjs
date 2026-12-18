import { applyRuleConfig, parseConfigText } from "../../src/runtime/config.mjs"
import { HARNESS_RULE_MAP } from "../../src/runtime/harness-rules.mjs"

const FAKE_ID = "harness/x-experimental-selftest"

export default async function ({ check }) {
  // injected into the live map: applyRuleConfig must see rules registered after module load
  HARNESS_RULE_MAP.set(FAKE_ID, { id: FAKE_ID, severity: "error", experimental: true })
  try {
    const exp = { rule: FAKE_ID, rel: "a.ts", severity: "error", line: 1 }
    const plain = { rule: "multi-line-comment", rel: "a.ts", severity: "error", line: 1 }
    const noConfig = applyRuleConfig([exp, plain], null)
    check(
      "exp-null-config: без конфиг-файла experimental-финдинг понижается до advisory, обычный не тронут",
      noConfig.length === 2 && noConfig[0].severity === "advisory" && noConfig[0].rule === FAKE_ID && noConfig[1] === plain,
      JSON.stringify(noConfig),
    )
    const emptyConfig = applyRuleConfig([exp], parseConfigText("", "test.yaml"))
    check(
      "exp-empty-config: пустой конфиг тоже даёт advisory",
      emptyConfig.length === 1 && emptyConfig[0].severity === "advisory",
      JSON.stringify(emptyConfig),
    )
    const offConfig = applyRuleConfig([exp], parseConfigText("experimentalRules: false\n", "test.yaml"))
    check("exp-off: experimentalRules: false выкидывает experimental-финдинг целиком", offConfig.length === 0, JSON.stringify(offConfig))
    const optIn = applyRuleConfig([exp], parseConfigText(`harnessRules:\n  ${FAKE_ID}: error\n`, "test.yaml"))
    check(
      "exp-opt-in: явная severity в harnessRules выигрывает у advisory-умолчания",
      optIn.length === 1 && optIn[0].severity === "error",
      JSON.stringify(optIn),
    )
    const fastPath = applyRuleConfig([plain], null)
    check("exp-fast-path: неexperimental финдинг проходит объектно без remap", fastPath.length === 1 && fastPath[0].rule === "multi-line-comment", JSON.stringify(fastPath))
    let overrideOk = false
    try {
      parseConfigText(`overrides:\n  - paths:\n      - "src/**"\n    rules:\n      integrity/test-skip: warning\n`, "test.yaml")
      overrideOk = true
    } catch {}
    check("ovr-harness-id: overrides принимает harness rule id без configUnknownRuleId", overrideOk, "parse threw")
    const overrideSev = applyRuleConfig(
      [{ rule: "integrity/test-skip", rel: "src/a.ts", severity: "error", line: 1 }],
      parseConfigText(`overrides:\n  - paths:\n      - "src/**"\n    rules:\n      integrity/test-skip: warning\n`, "test.yaml"),
    )
    check(
      "ovr-harness-apply: override severity применяется к harness-финдингу",
      overrideSev.length === 1 && overrideSev[0].severity === "warning",
      JSON.stringify(overrideSev),
    )
    let unknownThrown = false
    try {
      parseConfigText(`overrides:\n  - paths:\n      - "src/**"\n    rules:\n      no/such-rule: warning\n`, "test.yaml")
    } catch {
      unknownThrown = true
    }
    check("ovr-unknown-id: неизвестный id в overrides по-прежнему отклоняется", unknownThrown, "parse did not throw")
  } finally {
    HARNESS_RULE_MAP.delete(FAKE_ID)
  }
}
