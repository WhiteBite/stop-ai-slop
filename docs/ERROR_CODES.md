# Error codes and exit codes

Infrastructure failures (the scanner could not run, as opposed to findings in scanned
code) carry stable machine-readable codes of the form `SLOP-E-<CLASS>`. Both the Node
CLI and the native binary emit them.

## Where the codes appear

- **stderr (always)**: the human line is suffixed with `[SLOP-E-CLASS]`, followed by a
  `slop-gate: remediation: ...` line telling the operator what to do.
- **stdout (only when `--format json`, `--format sarif` or `--format agent` is active)**:
  exactly one JSON object line, emitted before the process exits:

  ```json
  {"error": {"code": "SLOP-E-CONFIG-INVALID", "message": "...", "remediation": "..."}}
  ```

  Infrastructure errors abort before any findings output, so stdout carries either a
  findings document or exactly one error object, never both. SARIF consumers: an aborted
  run cannot produce a valid SARIF log, so the error object is emitted in the same shape
  for all machine formats; harnesses should branch on exit code 2 first.

Errors without a code are usage mistakes (bad flags, impossible flag combinations) or
internal validation failures; they keep plain stderr text.

## Taxonomy

| Code | Failure class | Remediation summary |
| --- | --- | --- |
| `SLOP-E-GIT-MISSING` | git executable not found on PATH (`spawn git ENOENT`) | install git or fix PATH; `--staged`, `--diff` and repo file collection need it |
| `SLOP-E-GIT-TIMEOUT` | git command exceeded the 10s/output budget | check for hung git (fsmonitor, antivirus), retry, narrow scope |
| `SLOP-E-CONFIG-INVALID` | `.stop-ai-slop.yaml` malformed line or invalid value | fix key/value at the reported file:line; shapes in `schema/stop-ai-slop.schema.json` |
| `SLOP-E-CONFIG-KEY-UNKNOWN` | unknown config key in strict config (configVersion 1) | remove/rename the key; valid keys in the schema and `--help` |
| `SLOP-E-SCAN-SCOPE-EXCEEDED` | scan input exceeds the 256 MiB byte cap | narrow scope: `excludePaths` in config or scan a subdirectory |
| `SLOP-E-BASELINE-INVALID` | `stop-ai-slop.baseline.txt` malformed / foreign format | regenerate: `scan --baseline-write --force --reset` |
| `SLOP-E-BASELINE-UNREADABLE` | baseline file cannot be read at all | check permissions or recreate via `--force --reset` |
| `SLOP-E-RECEIPT-INVALID` | receipt malformed or fails trust verification | re-issue with `--verify`, validate with `--check-receipt` |
| `SLOP-E-HOOK-PAYLOAD-MALFORMED` | hook stdin is not the documented JSON payload | reinstall hooks (`--install-hooks`); see `docs/HARNESS_SUPPORT.md` |
| `SLOP-E-INPUT-FILE-UNREADABLE` | an input file (e.g. `--input`) cannot be read | check the path exists, is a file, and is readable |
| `SLOP-E-OUTPUT-UNWRITABLE` | output artifact cannot be written | check directory permissions, disk space, file locks |

The canonical table lives in code: `skill/scripts/src/runtime/i18n.mjs` (Node, with
ru/en remediation strings in `skill/scripts/messages.mjs`) and
`crates/slop-cli/src/errors.rs` (native, English). Both must stay in sync.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | scan ran; gate passed (or mode is informational) |
| 1 | scan ran; findings fail the gate (errors present, or warnings under `--strict`) |
| 2 | infrastructure or usage failure — the scan did not produce a verdict. All `SLOP-E-*` codes exit 2 |
| 75 | native hook entry points only: hook infrastructure failure, fail-closed for the harness |

Exit code 2 therefore conflates two machine-distinguishable situations: *usage errors*
(operator passed bad flags — fix the invocation) and *environment errors* (git missing,
config invalid — fix the machine/repo). The `SLOP-E-*` taxonomy disambiguates these in
the message channel; if a harness needs them distinguished in the exit code itself,
that is a proposed future change (e.g. exit 3 for usage errors), not yet implemented.
