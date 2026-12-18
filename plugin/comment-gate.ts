import type { Plugin } from "@opencode-ai/plugin"
import { appendAudit, evaluateEdit } from "../skill/scripts/scan.mjs"

export { detectCommentSlop } from "../skill/scripts/scan.mjs"
export type { Violation } from "../skill/scripts/scan.mjs"

appendAudit({ event: "loaded" })

function guard(tool: string, args: Record<string, unknown>) {
  const result = evaluateEdit(tool, args)
  if (!result.evaluated) {
    if (result.reason === "unparsed" || result.reason === "patch-unparsed" || result.reason === "unknown-tool") appendAudit({ verdict: "unevaluated", tool, filePath: result.filePath })
    return
  }
  for (const filePath of result.unevaluatedFiles ?? []) appendAudit({ verdict: "unevaluated", tool, filePath })
  if (!result.blocked) {
    appendAudit({ verdict: "passed", tool, filePath: result.filePath, added: result.addedCount })
    return
  }
  appendAudit({
    verdict: "blocked",
    tool,
    filePath: result.filePath,
    rules: result.violations.map((v) => v.rule),
    findings: result.violations.map((v) => ({ rule: v.rule, lineNo: v.lineNo, text: (v.lines[0] ?? "").slice(0, 120) })),
    added: result.addedCount,
  })
  throw new Error(result.message)
}

export const CommentGate: Plugin = async () => ({
  "tool.execute.before": async (input, output) => guard(input.tool, (output?.args ?? {}) as Record<string, unknown>),
})

async function setup(ctx: {
  tool: { hook(name: string, cb: (event: { tool: string; input: unknown }) => void): Promise<unknown> }
}) {
  await ctx.tool.hook("execute.before", (event) => {
    guard(event.tool, (event.input ?? {}) as Record<string, unknown>)
  })
}

export default { id: "stop-ai-slop", server: CommentGate, setup }
