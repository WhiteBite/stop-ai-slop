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

## npm platform packaging (migration stages 1-2)

The npm distribution follows the esbuild/swc/biome pattern: the main `stop-ai-slop`
package carries one small JavaScript shim per bin entry plus `optionalDependencies`
on six scoped platform packages, each holding exactly one native binary.

```
stop-ai-slop                  bin/stop-ai-slop.mjs (shim) + skill/ JS fallback
@stop-ai-slop/linux-x64       bin/stop-ai-slop       (os: linux,  cpu: x64)
@stop-ai-slop/linux-arm64     bin/stop-ai-slop       (os: linux,  cpu: arm64)
@stop-ai-slop/darwin-x64      bin/stop-ai-slop       (os: darwin, cpu: x64)
@stop-ai-slop/darwin-arm64    bin/stop-ai-slop       (os: darwin, cpu: arm64)
@stop-ai-slop/win32-x64       bin/stop-ai-slop.exe   (os: win32,  cpu: x64)
@stop-ai-slop/win32-arm64     bin/stop-ai-slop.exe   (os: win32,  cpu: arm64)
```

### Why optionalDependencies, not one fat package

Measured on the win32-x64 release build: 4.0 MB raw, 1.5 MB gzipped per platform.
A single package bundling all six platforms would add ~24 MB raw (~9 MB compressed)
to **every** install, including platforms the user never runs. With
optionalDependencies npm downloads only the package matching the user's `os`/`cpu`
(declared in each platform package.json) and silently skips the rest — one
~1.5 MB compressed download. npm tolerates resolution or installation failure of
optional dependencies (verified: registry 404 and `--offline` cache miss both exit 0),
so the main package installs cleanly even before any platform package is published,
and on platforms outside the matrix. Zero-dependency philosophy is preserved: the
optional packages are our own artifacts, no third-party code enters the install.

### Shim resolution order (`bin/stop-ai-slop.mjs`)

1. `STOP_AI_SLOP_NO_NATIVE` truthy (`1`, `true`, anything but `""`/`0`/`false`):
   straight to the Node scanner, no warning. Explicit opt-out.
2. `STOP_AI_SLOP_NATIVE_BIN` set: exec that path. Missing file or spawn failure
   falls back to Node **with a loud stderr warning**.
3. Platform key `${process.platform}-${process.arch}` outside the six-target
   matrix (musl Alpine counts as `linux-x64` — the gnu-linked binary will fail to
   start there and fall back loudly): fall back with warning.
4. `require.resolve("@stop-ai-slop/<key>/bin/stop-ai-slop[.exe]")` from the shim's
   own location. Package absent → fall back with warning.
5. Binary resolved: exec it with `stdio: inherit`, forward the exit code exactly.
   Spawn error (corrupt binary, lost exec bit, wrong libc) → fall back with warning.
   A binary that *starts* and then crashes does **not** fall back: its exit code is
   forwarded as-is, because re-running a partially completed scan in a second
   implementation could duplicate or contradict output.

Fallback is never silent except under explicit opt-out; the warning names the
reason and the opt-out variable. `STOP_AI_SLOP_SHIM_DEBUG=1` adds one stderr line
stating which path was chosen. `STOP_AI_SLOP_PLATFORM_KEY` overrides the platform
key — exists for the matrix-mock test and release-pipeline validation, not for users.

The shim itself runs under Node: npm implies Node at install time, and during
migration stages 1-2 Node is accepted for the shim process. The shim adds one small
Node process spawn in front of the native binary. Endgame for zero-Node purists
(stage 3 and later): install the verified binary directly outside npm per the
explicit-install section above and put it on `PATH` — no shim, no Node.

### Staging platform packages (local mechanics, nothing is published)

```sh
node skill/scripts/rust/package-native.mjs stage target/release/stop-ai-slop.exe win32-x64 dist/artifact-win32-x64
node skill/scripts/rust/package-npm.mjs stage dist/artifact-win32-x64 dist/npm/@stop-ai-slop/win32-x64
```

`package-npm.mjs stage` re-verifies the artifact through `package-native.mjs verify`
(digest, size, header, platform match), then writes a publishable package directory:
`package.json` with `os`/`cpu` restriction and exact version matching the main
package, `bin/` binary with POSIX exec bit, and the provenance `manifest.json`.
The version in `optionalDependencies` of the main package.json must equal the main
package version exactly; `tests/npm-native-shim/test.mjs` gates this. The matrix of
six platform builds and the actual `npm publish` calls are release-pipeline concerns
owned by the workflow automation, not by these mechanics.

### Validation

`tests/npm-native-shim/test.mjs` builds a mock `node_modules` layout and covers:
optionalDependencies/version/matrix sync of package.json, per-platform resolution of
all six targets, exec of the host-platform binary, exit-code forwarding through both
native and Node paths, loud fallback for missing/corrupt binaries and unsupported
platforms, silent opt-out, and `STOP_AI_SLOP_NATIVE_BIN` priority. Local smoke with
`npm pack` plus offline tarball install confirms the bin wiring end-to-end; a real
staged win32-x64 binary placed in `node_modules/@stop-ai-slop/win32-x64` is executed
through the npm-generated `.bin` shim with correct scan output.
