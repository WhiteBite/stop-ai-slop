# Experimental native artifacts

The npm/skill installation and diagnostics remain JavaScript; Node is the
default and the POSIX hook launcher can fall back to it. Native is opt-in. No
hook downloads anything. This is **not a native release**.

## Local staging

```sh
cargo build -p slop-cli --release --locked
mkdir -p dist/native
node skill/scripts/rust/package-native.mjs stage target/release/stop-ai-slop linux-x64 dist/native/linux-x64
node skill/scripts/rust/package-native.mjs verify dist/native/linux-x64
```

`stage` requires a new output directory. Supported labels are `linux-x64`,
`linux-arm64`, `darwin-x64`, `darwin-arm64`, `win32-x64`, and `win32-arm64`.
It accepts a regular file, checks a basic ELF, thin Mach-O or PE architecture
header, and writes the executable and a manifest with project version, size and
SHA-256. `verify` checks those fields and rejects symlinks and extra files.
Universal Mach-O is not accepted. The project version in the manifest comes from
the packaging project, not from examination of the executable.

**A manifest digest is not authentication.** An attacker who replaces the
binary can replace the manifest too. Header checks do not establish ABI,
provenance or code identity. Never execute an artifact merely because `verify`
succeeded.

## Manual GitHub Actions experiment

`.github/workflows/native-artifacts.yml` is `workflow_dispatch` only (GitHub must
first see the workflow file on the default branch to offer manual dispatch). It builds
and tests on GitHub-hosted Linux x64/arm64, macOS x64/arm64 and Windows x64
runners, stages the binary, requests a GitHub build-provenance attestation on
the binary, and uploads a workflow artifact retained for 14 days. Windows arm64
is accepted by the local packager but is **not** built in this workflow. There
is no automatic release, package publication, update or activation. A manually
selected branch/ref controls the executed workflow and source: treat artifacts
from untrusted refs as untrusted. Workflow runs, attestations and these platform
combinations have not yet been validated in real GitHub CI.

Only consider an artifact after independently choosing a reviewed source commit
and ref and reviewing the workflow at that commit. Download the matching
`native-<target>` artifact from the corresponding successful run. With a current
GitHub CLI supporting artifact attestations and the policy flags below, for
example (replace both values from a separately trusted review):

```sh
EXPECTED_REF=refs/heads/main
EXPECTED_COMMIT="REPLACE_WITH_REVIEWED_FULL_COMMIT_SHA"
# Linux example: use stop-ai-slop.exe for Windows artifacts.
gh attestation verify native-artifact/stop-ai-slop \
  --repo WhiteBite/stop-ai-slop \
  --signer-workflow WhiteBite/stop-ai-slop/.github/workflows/native-artifacts.yml \
  --source-ref "$EXPECTED_REF" --source-digest "$EXPECTED_COMMIT" \
  --deny-self-hosted-runners
```

Stop on any error or unsupported CLI flag. This verifies provenance for the
**binary**, not the manifest; it does not prove the code is safe, reproducible,
compatible with the local OS/ABI, or that a compromised build environment was
honest. The commit and ref must not be chosen solely from the downloaded
artifact or its workflow metadata. Attestations do not replace source and
workflow review, runner/dependency trust, release approval or OS code signing.
GitHub API access and the corresponding attestation must remain available.

## Explicit install and fallback

After successful verification, compute the SHA-256 of the **same verified
binary** independently, then pass that digest to the installer. Example on
POSIX, using Node (replace the path for Windows):

```sh
DIGEST=$(node -e 'const fs=require("fs"),c=require("crypto"); console.log(c.createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex"))' native-artifact/stop-ai-slop)
mkdir -p "$HOME/.local/lib/stop-ai-slop"
node skill/scripts/rust/package-native.mjs install native-artifact "$DIGEST" "$HOME/.local/lib/stop-ai-slop/native-2.1.2"
export STOP_AI_SLOP_NATIVE_BIN="$HOME/.local/lib/stop-ai-slop/native-2.1.2/stop-ai-slop"
STOP_AI_SLOP_EXPERIMENTAL_NATIVE=1 node skill/scripts/scan.mjs --install-hooks
```

Run the installer from a trusted matching version of the JS kit. It verifies
the complete artifact, requires the manifest digest to match the supplied
lowercase SHA-256, rehashes the copied bytes, checks the platform/architecture,
and creates a new private directory without overwriting an existing one. It
restores POSIX execute permissions lost in artifact downloads. All destination
parents must already exist and be real directories, not symlinks. It does not
verify attestations or fetch artifacts: passing the digest from an untrusted
manifest or unverified binary defeats its trust check. Keep the downloaded files
and destination protected from other writers throughout verification and
installation; the filesystem checks are not race-free. No automatic rollback or
updates are provided. Static target checks do not prove dynamic library or OS
compatibility.

The variable must be present in the harness process environment. Missing binaries
and clean framed delegation use Node; incompatible frames, crashes or uncertain
native effects now fail closed without replay. See `V4_REMAINING.md`; the launcher
does not authenticate the binary. Removing the
variable makes the installed launcher use Node. Reinstalling with a different
opt-in does not rewrite existing scanner-like hooks; review and manually migrate
the intended entries if you want to change the installed command. The launcher
is POSIX-only and requires Node even when the native binary is available; see
`V4_REMAINING.md` for limits and failure behavior. The CLI and local packaging support Windows. Native
and fallback semantics still have documented limitations; real harness and
cross-platform validation remain release blockers.
