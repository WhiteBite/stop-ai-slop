import { readFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { toAgentFormat, findingsToText, UNTRUSTED_BEGIN, UNTRUSTED_NOTE } from "../../src/runtime/report.mjs"

export default async function ({ check, selfRoot, selfPath }) {
  const fixDir = join(selfRoot, "tests", "fixtures", "injection")
  const snippetPayloads = JSON.parse(readFileSync(join(fixDir, "snippet-payloads.json"), "utf8"))
  const filenamePayloads = JSON.parse(readFileSync(join(fixDir, "filename-payloads.json"), "utf8"))
  const mod = await import(pathToFileURL(selfPath).href)

  for (const payload of snippetPayloads) {
    const content = `${payload.line}\n// trailing line of the run\nconst x = 1\n`
    const result = mod.evaluateEdit("write", { filePath: `inj-${payload.name}.ts`, content })
    const message = result.message ?? ""
    const missing = (payload.forbidden ?? []).filter((frag) => frag !== "" && message.includes(frag))
    check(
      `injection-snippet: ${payload.name} payload fragments absent from the blocking message`,
      result.blocked === true && missing.length === 0,
      JSON.stringify({ blocked: result.blocked, leaked: missing, head: message.slice(0, 160) }),
    )
    check(
      `injection-snippet: ${payload.name} blocking message carries the untrusted-data boundary`,
      result.blocked === true && message.includes(UNTRUSTED_BEGIN),
      message.slice(0, 160),
    )
    for (const frag of payload.mustSurvive ?? []) {
      check(
        `injection-snippet: ${payload.name} benign fragment «${frag}» survives unredacted`,
        message.includes(frag),
        message.slice(0, 200),
      )
    }
  }

  for (const entry of filenamePayloads) {
    const findings = [{ rel: entry.rel, rule: "changelog-marker", severity: "error", lineNo: 3, lines: ["// became: x"] }]
    const agent = toAgentFormat(findings)
    const text = findingsToText(findings, false, false)
    const leaked = (entry.forbidden ?? []).filter((frag) => frag !== "" && (agent.includes(frag) || text.includes(frag)))
    check(
      `injection-filename: ${entry.name} control/payload chars stripped in agent and text output`,
      leaked.length === 0,
      JSON.stringify({ leaked }),
    )
    if (entry.rel.includes("\n")) {
      const forged = agent.split("\n").concat(text.split("\n")).some((line) => line.startsWith("FAKELINE"))
      check(
        `injection-filename: ${entry.name} newline in path cannot forge output lines`,
        forged === false,
        agent.slice(0, 200),
      )
    }
    if (typeof entry.maxLen === "number") {
      check(
        `injection-filename: ${entry.name} path is length-capped in agent output`,
        !agent.includes("a".repeat(entry.maxLen)) && !text.includes("a".repeat(entry.maxLen)),
        "uncapped path repetition survives",
      )
    }
    if (entry.noteOnly === true) {
      check(
        `injection-filename: ${entry.name} agent output carries the untrusted-data note`,
        agent.includes(UNTRUSTED_NOTE),
        agent.slice(0, 200),
      )
    }
  }
}
