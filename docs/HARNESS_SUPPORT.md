# Harness integration inventory

Generated from vendored harness-kit 2.0.0; run `node skill/scripts/gen-harness-support.mjs --write` after registry or integration changes.

Registry status and surfaces below are kit metadata, **not** evidence that stop-ai-slop has been tested with that harness or version. Only the final column describes this project's current integration. A dash or absent surface is not a statement about what the product itself supports.

Automatic installer tests exercise config generation, preservation of representative foreign hooks and idempotence. They do not launch the agents. The Node `--mcp` stdio server can be configured manually by compatible clients; client-by-client MCP setup and interoperability are not established by this table. Skill discovery, hook events, payloads and exits require testing against real product versions.

For shared Codex, Devin and optional Claude hook files, a recognized scanner-like command causes the entire file to be left untouched for manual review; path conventions are not proof of ownership. Existing Copilot configs are also preserved unless byte-identical to the requested content. New entries are appended only when there is no recognized scanner-like command and the target event has a compatible shape; unrelated event arrays are preserved. Repeated installs do not duplicate recognized hooks, but changing paths, matcher, mode or launcher requires manual review and migration. Command recognition can miss other spellings and is not authentication. Hook JSON with duplicate keys or invalid UTF-8 is skipped. All selected targets are planned before writing; input and generated output are limited to 4 MiB, and read-only targets requiring changes abort before writes. Existing configs use bounded descriptor/path and byte checks before replacement; new configs are published by exclusive hard link and may fail on filesystems that disallow hard links. POSIX mode bits are preserved for replacements. JSON merge reserializes shared configs and can change formatting or remove a BOM. Replacement may lose ACLs, xattrs or file identity; a crash or cleanup failure may leave a temporary file, and a cleanup error after publication can report failure even though the config was created. Path checks are not race-free, and installation is not transactional: a later error may leave other surfaces updated.

Rules and npm/pre-commit installation check targets for static symlinks and non-regular or hardlinked files before writing. Cursor, Devin, Windsurf, Aider and Cline files are left untouched if they differ from the current generated version, even when a marker is present. Copilot preserves the surrounding file and skips ambiguous or modified generated blocks. All rules targets are planned before writes; input and output are limited to 4 MiB, invalid UTF-8 is skipped, Copilot text containing NUL is skipped, and a read-only Copilot target needing an append aborts before writes. Existing Copilot files are checked by descriptor/path metadata and bytes before replacement; new files are published by exclusive hard link. Filesystems that disallow hard links reject creation. POSIX mode bits are preserved on replacement; ACLs, xattrs and file identity may be lost. A crash or cleanup failure may leave a temporary file, and a cleanup error after publication can report failure even though the file was created. These checks are not race-free and later failures may leave earlier rules files written. Older generated content therefore does not update automatically: review and manually migrate the file or block before reinstalling. Markers are conventions, not authentication. Ambiguous, modified or older pre-commit blocks abort `--install` before changes; a current canonical block can switch `--strict` modes. Review and migrate old blocks manually. Pre-commit reads and updated output are limited to 4 MiB; invalid UTF-8, NUL and read-only files requiring an update are refused. A same-directory temporary file created with mode 0600 (subject to umask), then set to the final POSIX mode before publication, and best-effort version checks protect existing hooks from some changes; a new hook is published by an exclusive hard link, which can fail on filesystems that do not support it. On POSIX the writer adds only owner execute without widening other existing mode bits; new hooks can be owner-only. An interrupted run or cleanup error can leave a temporary file, and a cleanup error after publication can report failure even though the hook was created. Invalid UTF-8 or duplicate keys in package.json abort installation before pre-commit changes. Package reads and the updated output are limited to 4 MiB, use best-effort descriptor/path version checks and a same-directory temporary file created with mode 0600 (subject to umask) and set to the final POSIX mode before rename. Read-only files are refused; POSIX mode bits are preserved. Replacement may lose ACLs, xattrs or file identity, interrupted runs may leave a temporary file, and a race remains between validation and rename. Existing npm script keys are never replaced based on a scanner path. A nonidentical command, including an earlier strict mode, aborts installation before changing package.json or pre-commit; review and migrate the conflict deliberately. Missing keys are added only when no conflicts exist. Path checks and multi-file writes are not race-free or transactional.

A POSIX-only experimental native pre-tool launcher can be explicitly installed for Codex, Devin and Copilot, and for the optional Claude prompt and stop guards; see `docs/V4_REMAINING.md` for setup, Node fallback and limitations. The default remains Node. Doctor checks that both the launcher and its Node scanner exist; when configured, it also reports whether the binary is executable in the doctor process environment. It does not execute the binary or verify protocol, trust, or a real harness.

| Registry ID | Harness | Registry status | Registry surfaces | stop-ai-slop integration |
| --- | --- | --- | --- | --- |
| claude | Claude Code | stable | hooks, skills, mcp | Bundled plugin; optional Stop/UserPromptSubmit hooks via `--install-hooks --epistemic` |
| codex | Codex CLI | stable | hooks, skills, mcp | Project hook via `--install-hooks` |
| opencode | OpenCode | stable | skills, plugin, mcp | Separate write-time plugin; setup is manual |
| gemini | Gemini CLI | stable | hooks, mcp | Hook snippet printed by `--install-hooks`; manual configuration |
| qwen | Qwen Code | experimental | hooks | Hook snippet printed by `--install-hooks`; manual configuration |
| cursor | Cursor | stable | hooks, rules, mcp | Project rules via `--install-rules` |
| windsurf | Windsurf | stable | rules, mcp | Rules via `--install-rules` |
| aider | Aider | stable | rules | Rules via `--install-rules`; invoke Aider with `--read CONVENTIONS.md` |
| cline | Cline | stable | rules, plugin, mcp | Rules via `--install-rules` |
| kiro | Kiro | stable | hooks, mcp | No harness-specific automatic adapter |
| devin | Devin CLI | stable | hooks, rules | Project hook and rules via `--install-hooks` / `--install-rules` |
| copilot | VS Code Copilot (local hooks) | preview | hooks, rules | Project hook and rules via `--install-hooks` / `--install-rules` |
| crush | Crush | experimental | hooks | No harness-specific automatic adapter |
| vscode | VS Code (MCP) | experimental | mcp | No harness-specific automatic adapter |
| roo | Roo Code | experimental | mcp | No harness-specific automatic adapter |
| zed | Zed | experimental | mcp | No harness-specific automatic adapter |
| factory | Factory (Droid) | experimental | mcp | No harness-specific automatic adapter |
| goose | goose | experimental | hooks, skills | No harness-specific automatic adapter |
| hermes | Hermes Agent | experimental | hooks, skills | No harness-specific automatic adapter |
| openhands | OpenHands | experimental | hooks, skills | No harness-specific automatic adapter |
| continue | Continue | experimental | hooks, skills | No harness-specific automatic adapter |
| junie | Junie | experimental | hooks, skills, mcp | No harness-specific automatic adapter |
| oh-my-pi | Oh My Pi | experimental | skills, mcp | No harness-specific automatic adapter |
| pi | Pi | experimental | skills, mcp | No harness-specific automatic adapter |
| kimi-code | Kimi Code | experimental | skills, mcp | No harness-specific automatic adapter |
| amp | Amp | experimental | skills, mcp | No harness-specific automatic adapter |
| zcode | ZCode | experimental | hooks, skills, mcp | No harness-specific automatic adapter |
| deepseek | DeepSeek Harness | experimental | skills | No harness-specific automatic adapter |
| git | git (pre-commit enforcement surface) | stable | hooks | Pre-commit marker block via `--install` |

`--doctor` checks scanner (and experimental launcher, when configured) path existence in existing Codex, Devin, Copilot and optional Claude hook configs. A successful path check does not verify event registration, command execution, payload compatibility, MCP or skills. Its native-binary check is informational and does not verify protocol, trust or the harness process environment. Missing optional surfaces are informational.
