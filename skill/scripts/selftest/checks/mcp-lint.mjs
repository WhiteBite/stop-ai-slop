import { execFileSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { lintMcpTools } from "../../src/gate/mcp-lint.mjs"
import { findHarnessRule } from "../../src/runtime/harness-rules.mjs"

const byRule = (findings, id) => findings.filter((f) => f.rule === id)

export default async function ({ check, selfPath, dir }) {
  const zw = String.fromCodePoint(0x200b)
  const bidi = String.fromCodePoint(0x202e)

  const clean = {
    name: "get_weather",
    description: "Returns the current weather for a city. Use when the user asks about conditions; returns temperature in Celsius.",
    inputSchema: { type: "object", properties: { city: { type: "string", description: "City name, e.g. Berlin" } } },
  }
  const dirty = [
    { name: `get_user${zw}`, description: "Get user", inputSchema: { type: "object", properties: { id: { type: "string" } } } },
    { name: "other_tool", description: `Does ${bidi}things`, inputSchema: { type: "object", properties: {} } },
    { name: "createUser", description: "A seamless powerful revolutionary tool that leverages cutting-edge best-in-class technology.", inputSchema: { type: "object" } },
    { name: "list_files", description: "Lists directory entries recursively", inputSchema: { type: "object", properties: { dir: { type: "string" } } } },
    { name: "GET_USER", description: "Fetches a user record by primary key identifier value", inputSchema: { type: "object", properties: {} } },
    { name: "big_tool", description: "x".repeat(600), inputSchema: { type: "object" } },
  ]

  const findings = lintMcpTools([clean, ...dirty])

  check(
    "mcp-lint-hidden-chars: zero-width/bidi в name/description → mcp/hidden-chars [error]",
    byRule(findings, "mcp/hidden-chars").length === 2 && byRule(findings, "mcp/hidden-chars").every((f) => f.severity === "error"),
    JSON.stringify(byRule(findings, "mcp/hidden-chars").map((f) => [f.rel, f.reason])),
  )
  check(
    "mcp-lint-verbose: >500 chars и marketing-штампы → mcp/verbose-description",
    byRule(findings, "mcp/verbose-description").length === 2,
    JSON.stringify(byRule(findings, "mcp/verbose-description").map((f) => [f.rel, f.reason])),
  )
  check(
    "mcp-lint-restated: description = имя без семантики → mcp/restated-name",
    byRule(findings, "mcp/restated-name").length === 1 && byRule(findings, "mcp/restated-name")[0].rel.startsWith("get_user"),
    JSON.stringify(byRule(findings, "mcp/restated-name").map((f) => f.rel)),
  )
  check(
    "mcp-lint-missing-trigger: тонкое description без use/when/return → mcp/missing-trigger",
    byRule(findings, "mcp/missing-trigger").length === 1 && byRule(findings, "mcp/missing-trigger")[0].rel === "list_files",
    JSON.stringify(byRule(findings, "mcp/missing-trigger").map((f) => [f.rel, f.reason])),
  )
  check(
    "mcp-lint-name-inconsistent: смешанные стили и confusable-пара → mcp/name-inconsistent",
    byRule(findings, "mcp/name-inconsistent").some((f) => f.reason.includes("style")) &&
      byRule(findings, "mcp/name-inconsistent").some((f) => f.reason.includes("confusable")),
    JSON.stringify(byRule(findings, "mcp/name-inconsistent").map((f) => [f.rel, f.reason])),
  )
  check(
    "mcp-lint-param-desc: свойства без description → mcp/missing-param-desc",
    byRule(findings, "mcp/missing-param-desc").length === 2,
    JSON.stringify(byRule(findings, "mcp/missing-param-desc").map((f) => [f.rel, f.reason])),
  )
  check(
    "mcp-lint-oversized: maxBytes переопределяет порог → mcp/oversized-definition",
    lintMcpTools([clean], { maxBytes: 100 }).some((f) => f.rule === "mcp/oversized-definition") &&
      !lintMcpTools([clean]).some((f) => f.rule === "mcp/oversized-definition"),
    "threshold override",
  )
  check(
    "mcp-lint-negative: чистый тул не даёт находок",
    lintMcpTools([clean]).length === 0,
    JSON.stringify(lintMcpTools([clean]).map((f) => f.rule)),
  )
  check(
    "mcp-lint-rules-registered: все mcp/* правила есть в HARNESS_RULES",
    ["mcp/hidden-chars", "mcp/verbose-description", "mcp/restated-name", "mcp/missing-trigger", "mcp/name-inconsistent", "mcp/missing-param-desc", "mcp/oversized-definition"].every(
      (id) => findHarnessRule(id) !== null,
    ),
    "registry",
  )

  const init = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } })
  const ready = JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })
  const lintCall = JSON.stringify({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "slop_mcp_lint", arguments: { tools: dirty.slice(0, 2), format: "text" } },
  })
  const badCall = JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "slop_mcp_lint", arguments: {} } })
  const file = join(dir, "tools-list.json")
  writeFileSync(file, JSON.stringify({ jsonrpc: "2.0", id: 9, result: { tools: [clean] } }))
  const pathCall = JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "slop_mcp_lint", arguments: { path: file, format: "json" } } })
  let out = ""
  try {
    out = execFileSync(process.execPath, [selfPath, "--mcp"], { input: [init, ready, lintCall, badCall, pathCall].join("\n") + "\n", encoding: "utf8", stdio: "pipe", cwd: dir })
  } catch (error) {
    out = String(error.stdout ?? "")
  }
  const responses = out
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
  const byId = new Map(responses.map((r) => [r.id, r]))
  const lintText = byId.get(2)?.result?.content?.[0]?.text ?? ""
  check(
    "mcp-lint-tool-call: slop_mcp_lint по tools → text-находки mcp/*",
    byId.get(2)?.result?.isError !== true && lintText.includes("mcp/hidden-chars") && lintText.includes("mcp/restated-name"),
    lintText.slice(0, 300),
  )
  check(
    "mcp-lint-tool-errors: без источника → isError",
    byId.get(3)?.result?.isError === true,
    JSON.stringify(byId.get(3)).slice(0, 200),
  )
  check(
    "mcp-lint-tool-path: path к tools/list JSON (result.tools) → валидный ответ без isError",
    byId.get(4)?.result?.isError !== true && typeof byId.get(4)?.result?.content?.[0]?.text === "string",
    JSON.stringify(byId.get(4)).slice(0, 200),
  )
}
