#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { loadRegistry } from "./vendor/harness-kit/src/index.mjs"
import { ADAPTER_DESCRIPTIONS, AGENT_HOOK_ADAPTERS, PRINTED_HOOK_ADAPTERS, RULE_ADAPTERS } from "./src/ops/harness-surfaces.mjs"

const target = fileURLToPath(new URL("../../docs/HARNESS_SUPPORT.md", import.meta.url))
const registry = loadRegistry()
const installed = ADAPTER_DESCRIPTIONS
for (const id of [...AGENT_HOOK_ADAPTERS.map((entry) => entry.id), ...PRINTED_HOOK_ADAPTERS, ...RULE_ADAPTERS]) {
  if (!registry.harnesses[id] || !installed[id]) throw new Error(`missing registry entry or integration description for ${id}`)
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
  "", "For shared Codex, Devin and optional Claude hook files, a recognized scanner-like command causes the entire file to be left untouched for manual review; path conventions are not proof of ownership. Existing Copilot configs are also preserved unless byte-identical to the requested content. New entries are appended only when there is no recognized scanner-like command and the target event has a compatible shape; unrelated event arrays are preserved. Repeated installs do not duplicate recognized hooks, but changing paths, matcher, mode or launcher requires manual review and migration. Command recognition can miss other spellings and is not authentication. Hook JSON with duplicate keys or invalid UTF-8 is skipped. All targets are checked for static symlinks, hardlinks and non-regular files before writes, but installation is not transactional or race-free; a later error may leave other surfaces updated.",
  "", "Rules and npm/pre-commit installation check targets for static symlinks and non-regular or hardlinked files before writing. Cursor, Devin, Windsurf, Aider and Cline files are left untouched if they differ from the current generated version, even when a marker is present. Copilot preserves the surrounding file and skips ambiguous or modified generated blocks. Older generated content therefore does not update automatically: review and manually migrate the file or block before reinstalling. Markers are conventions, not authentication. Ambiguous, modified or older pre-commit blocks abort `--install` before changes; a current canonical block can switch `--strict` modes. Review and migrate old blocks manually. On POSIX the pre-commit writer restricts the process-wide umask during the synchronous temporary write, restores it afterward, and adds only owner execute without widening other existing mode bits; new hooks can be owner-only. A failed kit write may leave a restricted temporary file. Invalid UTF-8 or duplicate keys in package.json abort installation before pre-commit changes. Existing npm script keys are never replaced based on a scanner path; nonidentical commands, including an earlier strict mode, are preserved and reported. Missing keys are added. Switching strict mode may update a canonical pre-commit block while preserving an older npm script, so review the reported conflict and migrate deliberately. Path checks and multi-file writes are not race-free or transactional.",
  "", "A POSIX-only experimental native pre-tool launcher can be explicitly installed for Codex, Devin and Copilot, and for the optional Claude prompt and stop guards; see `docs/V4_REMAINING.md` for setup, Node fallback and limitations. The default remains Node. Doctor checks that both the launcher and its Node scanner exist; when configured, it also reports whether the binary is executable in the doctor process environment. It does not execute the binary or verify protocol, trust, or a real harness.",
  "", "| Registry ID | Harness | Registry status | Registry surfaces | stop-ai-slop integration |", "| --- | --- | --- | --- | --- |", ...rows, "",
  "`--doctor` checks scanner (and experimental launcher, when configured) path existence in existing Codex, Devin, Copilot and optional Claude hook configs. A successful path check does not verify event registration, command execution, payload compatibility, MCP or skills. Its native-binary check is informational and does not verify protocol, trust or the harness process environment. Missing optional surfaces are informational.", "",
].join("\n")
if (process.argv[2] === "--write") { writeFileSync(target, content); console.log("gen-harness-support: wrote inventory") }
else if (process.argv[2] === "--check") { if (readFileSync(target, "utf8") !== content) { console.error("gen-harness-support: inventory out of sync"); process.exitCode = 1 } else console.log("gen-harness-support: in sync") }
else { console.error("usage: gen-harness-support.mjs --write | --check"); process.exitCode = 2 }
