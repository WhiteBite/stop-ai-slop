// Project adapters, not a statement of live compatibility with any harness.
export const AGENT_HOOK_ADAPTERS = Object.freeze([
  { id: "codex", optional: false, modes: ["--pre-tool"] },
  { id: "devin", optional: false, modes: ["--pre-tool"] },
  { id: "copilot", optional: false, modes: ["--pre-tool"] },
  { id: "claude", optional: true, modes: ["--stop-check", "--prompt-guard"] },
])
export const RULE_ADAPTERS = Object.freeze(["cursor", "windsurf", "aider", "cline", "devin", "copilot"])
export const PRINTED_HOOK_ADAPTERS = Object.freeze(["gemini", "qwen"])

export const ADAPTER_DESCRIPTIONS = Object.freeze({
  claude: "Bundled plugin; optional Stop/UserPromptSubmit hooks via `--install-hooks --epistemic`",
  codex: "Project hook via `--install-hooks`",
  opencode: "Separate write-time plugin; setup is manual",
  gemini: "Hook snippet printed by `--install-hooks`; manual configuration",
  qwen: "Hook snippet printed by `--install-hooks`; manual configuration",
  cursor: "Project rules via `--install-rules`",
  windsurf: "Rules via `--install-rules`",
  aider: "Rules via `--install-rules`; invoke Aider with `--read CONVENTIONS.md`",
  cline: "Rules via `--install-rules`",
  devin: "Project hook and rules via `--install-hooks` / `--install-rules`",
  copilot: "Project hook and rules via `--install-hooks` / `--install-rules`",
  git: "Pre-commit marker block via `--install`",
})
