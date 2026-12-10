# stop-ai-slop v3.0.0 release notes draft

**Headline: v3 is the first native-binary release line.** The Rust implementation now covers the main scanner, harness, installer, MCP and verification surfaces, while the npm package keeps a transparent Node fallback. This is also a positioning correction: the stable core remains the deterministic comment/security gate; the wider agent-harness layers are experimental and are labeled that way.

## Install

### npm (all supported platforms)

```sh
npm i -D stop-ai-slop
npx stop-ai-slop --install
npx stop-ai-slop --doctor
```

Requires Node.js 18 or newer. The `stop-ai-slop` bin is a shim. When the matching optional `@stop-ai-slop/<platform>-<arch>` package is installed it runs the native binary; otherwise it falls back to the bundled Node implementation and prints a one-line warning. Pin the Node implementation with:

```sh
STOP_AI_SLOP_NO_NATIVE=1 npx stop-ai-slop scan
```

Or point at a manually installed binary:

```sh
STOP_AI_SLOP_NATIVE_BIN=/path/to/stop-ai-slop npx stop-ai-slop scan
```

### Direct native archives

Every archive contains the executable and a `manifest.json`. Download the archive for your platform and `SHA256SUMS.txt` from the GitHub release, then verify before extraction:

```sh
gh release download v3.0.0 --repo WhiteBite/stop-ai-slop \
  --pattern 'stop-ai-slop-3.0.0-*' --pattern SHA256SUMS.txt
sha256sum -c SHA256SUMS.txt   # macOS: shasum -a 256 -c SHA256SUMS.txt
```

Verify provenance for the exact archive you will run:

```sh
gh attestation verify stop-ai-slop-3.0.0-linux-x64.tar.gz \
  --repo WhiteBite/stop-ai-slop \
  --signer-workflow WhiteBite/stop-ai-slop/.github/workflows/native-artifacts.yml \
  --source-ref refs/tags/v3.0.0
```

#### Linux x64 / ARM64

```sh
tar -xzf stop-ai-slop-3.0.0-linux-x64.tar.gz     # or linux-arm64
./stop-ai-slop-linux-x64/stop-ai-slop --version
```

Linux builds are static musl executables.

#### macOS Intel / Apple silicon

```sh
tar -xzf stop-ai-slop-3.0.0-darwin-arm64.tar.gz  # or darwin-x64
./stop-ai-slop-darwin-arm64/stop-ai-slop --version
```

The macOS binaries are unsigned and not notarized. Gatekeeper may quarantine or block them. Only after checksum and provenance verification, remove quarantine from the extracted binary if you trust it:

```sh
xattr -d com.apple.quarantine ./stop-ai-slop-darwin-arm64/stop-ai-slop
```

#### Windows x64 / ARM64

Download the matching `.zip`, compare `Get-FileHash <archive> -Algorithm SHA256` with `SHA256SUMS.txt`, verify the attestation, then extract with `Expand-Archive` and run:

```powershell
.\stop-ai-slop-win32-x64\stop-ai-slop.exe --version
```

The Windows binaries are unsigned. SmartScreen may warn or mark the download. Only after verification, use `Unblock-File` on the archive or executable, or choose **More info** → **Run anyway** if Windows prompts.

Checksums, attestations, SmartScreen and Gatekeeper do not prove that the code is safe. Review the tagged source and workflow, verify the exact bytes, and run them only under a trust decision you control.

### Homebrew

The formula continues to wrap the npm package and therefore requires Node:

```sh
brew tap WhiteBite/stop-ai-slop https://github.com/WhiteBite/stop-ai-slop
brew install WhiteBite/stop-ai-slop/stop-ai-slop
```

The formula is updated after npm publication because its SHA-256 covers the published npm tarball.

## What changed since v2.1.2

- Native Rust implementation across scan/diff/staged, fix, baseline, harness layers, UI/prose, receipts/mutation, MCP, install/uninstall/doctor and output formats.
- Six-platform native release matrix: Linux x64/ARM64 (static musl), macOS x64/ARM64, Windows x64/ARM64.
- npm platform-package layout plus Node fallback; native archives carry checksums and GitHub build-provenance attestations.
- Experimental agent-harness layers: integrity/reward-hacking checks, architecture/import graph, drift, clone detection, prose and UI gates.
- Canonical CLI subcommands, stricter config validation, strict suppression grammar, advisory severity, warnings in all output formats and actionable infrastructure error codes.
- Fail-closed portable git hooks, commit-msg enforcement, ownership-aware uninstall and rollback on interrupted installation.
- Large security hardening pass across filesystem, git, process, hook, MCP, mutation and receipt boundaries.

## Migration from v2

1. Upgrade and reinstall the hooks:

   ```sh
   npm i -D stop-ai-slop@3.0.0
   npx stop-ai-slop --install
   npx stop-ai-slop --doctor
   ```

2. Positional scan paths now resolve from the process working directory. Restore v2 repo-root-relative behavior with `--path-base repo` or `STOP_AI_SLOP_PATH_BASE=repo`.
3. English is the default message language. Use `--lang ru` or `STOP_AI_SLOP_LANG=ru` for Russian output.
4. `.stop-ai-slop.yaml` is strict: unknown keys and malformed lines are exit-2 errors. Fix the config, or temporarily add `configVersion: 2` for legacy warn-and-ignore behavior.
5. Suppressions need explicit rule ids and a reason: `// stop-ai-slop-ignore-next-line <rule-id> -- <reason>`.
6. Baseline matching is more conservative in diffs: added-line findings are not masked, and repeated fingerprints collapse to one masked finding.
7. If the native binary does not implement a Node-only surface you use, invoke the Node implementation with `STOP_AI_SLOP_NO_NATIVE=1` or run `node node_modules/stop-ai-slop/skill/scripts/scan.mjs`. The authoritative exceptions are in `docs/NATIVE_MODE_MATRIX.md`.
8. `--trend`, `--diff-test`, trusted receipt v2/`--attest*`, prompt-guard/prompt rewriting and `slop_mcp_lint` were removed. They never shipped in public npm v2.1.2, so most users need no action. If you followed unreleased `main`, delete those integrations; v1 `--verify`/`--check-receipt` and receipt-aware `--stop-check` remain.

## Known release caveats

- The direct native binary is broad but not a byte-for-byte replacement for every internal Node validation surface. `--self-test`, bench/audit internals, Node hook payload entry points, `--help`, `--import`, `--path-base` and a small set of explicitly refused surfaces remain outside the native contract; see `docs/NATIVE_MODE_MATRIX.md`.
- Native binaries are unsigned. OS friction on macOS and Windows is expected until a signing decision is made.
- The npm optional platform packages must be published for the shim to prefer native in fresh npm installs. Without them the shim remains functional but uses the Node fallback.
