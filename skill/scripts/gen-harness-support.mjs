#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { loadRegistry } from "./vendor/harness-kit/src/index.mjs"

const target = fileURLToPath(new URL("../../docs/HARNESS_SUPPORT.md", import.meta.url))
const registry = loadRegistry()
const installed = {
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
}
const surfaces = ["hooks", "skills", "rules", "plugin", "mcp"]
const rows = Object.entries(registry.harnesses).map(([id, h]) => {
  const declared = surfaces.filter((key) => h[key] != null && (!Array.isArray(h[key]) || h[key].length > 0)).join(", ") || "—"
  return `| ${id} | ${h.name.replaceAll("|", "\\|")} | ${h.status ?? "unspecified"} | ${declared} | ${installed[id] ?? "No harness-specific automatic adapter"} |`
})
const content = [
  "# Harness integration inventory", "",
  "Generated from vendored harness-kit " + registry.registryVersion + "; run `node skill/scripts/gen-harness-support.mjs --write` after registry or integration changes.",
  "", "Registry status and surfaces below are kit metadata, **not** evidence that stop-ai-slop has been tested with that harness or version. Only the final column describes this project's current integration. A dash or absent surface is not a statement about what the product itself supports.",
  "", "Automatic installer tests exercise config generation, preservation of representative foreign hooks and idempotence. They do not launch the agents. The Node `--mcp` stdio server can be configured manually by compatible clients; client-by-client MCP setup and interoperability are not established by this table. Skill discovery, hook events, payloads and exits require testing against real product versions.",
  "", "For shared Codex, Devin and optional Claude hook files, the installer recognizes its current scanner command and legacy paths containing a `stop-ai-slop` directory. Ambiguous commands such as another `scan.mjs --pre-tool` are left untouched, even if they happen to be an old installation. The legacy path convention remains a heuristic, not cryptographic ownership; check the config when migrating. The Copilot tool-specific file is refreshed only when its existing config matches the canonical owned shape; malformed, foreign or modified configs are preserved and reported as skipped. All hook targets are checked for symlinks before writes, but installation is not transactional; a later error may leave other surfaces updated.",
  "", "A POSIX-only experimental native pre-tool launcher can be explicitly installed for Codex, Devin and Copilot, and for the optional Claude prompt and stop guards; see `docs/V4_REMAINING.md` for setup, Node fallback and limitations. The default remains Node. Doctor checks that both the launcher and its Node scanner exist; when configured, it also reports whether the binary is executable in the doctor process environment. It does not execute the binary or verify protocol, trust, or a real harness.",
  "", "| Registry ID | Harness | Registry status | Registry surfaces | stop-ai-slop integration |", "| --- | --- | --- | --- | --- |", ...rows, "",
  "`--doctor` checks scanner (and experimental launcher, when configured) path existence in existing Codex, Devin, Copilot and optional Claude hook configs. A successful path check does not verify event registration, command execution, payload compatibility, MCP or skills. Its native-binary check is informational and does not verify protocol, trust or the harness process environment. Missing optional surfaces are informational.", "",
].join("\n")
if (process.argv[2] === "--write") { writeFileSync(target, content); console.log("gen-harness-support: wrote inventory") }
else if (process.argv[2] === "--check") { if (readFileSync(target, "utf8") !== content) { console.error("gen-harness-support: inventory out of sync"); process.exitCode = 1 } else console.log("gen-harness-support: in sync") }
else { console.error("usage: gen-harness-support.mjs --write | --check"); process.exitCode = 2 }
