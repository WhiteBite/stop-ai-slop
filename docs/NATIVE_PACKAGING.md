# Native binary packaging and releases

The Rust executable is packaged as a release asset, but the CLI surface is still
the subset documented in `NATIVE_MODE_MATRIX.md`. Node remains the reference
implementation and the hook fallback during the migration. A native binary runs
without Node when invoked directly; the POSIX hook launcher and the trusted
installer still use the JavaScript kit.

## Release pipeline

`.github/workflows/native-artifacts.yml` runs only on `v*` tags and manual
`workflow_dispatch` testing. It does not run on pull requests, so the six-platform
matrix does not consume PR CI time. Manual dispatch builds and uploads workflow
artifacts but never creates or edits a release; because the dispatch ref selects
both source and workflow, treat manual artifacts from an unreviewed ref as
untrusted. Tag runs create or update the matching GitHub Release after every
target succeeds.

The matrix is:

| Target label | Runner | Rust target | Archive |
| --- | --- | --- | --- |
| `linux-x64` | `ubuntu-24.04` | `x86_64-unknown-linux-musl` | `.tar.gz` |
| `linux-arm64` | `ubuntu-24.04-arm` | `aarch64-unknown-linux-musl` | `.tar.gz` |
| `darwin-x64` | `macos-15-intel` | `x86_64-apple-darwin` | `.tar.gz` |
| `darwin-arm64` | `macos-15` | `aarch64-apple-darwin` | `.tar.gz` |
| `win32-x64` | `windows-2022` | `x86_64-pc-windows-msvc` | `.zip` |
| `win32-arm64` | `windows-11-arm` | `aarch64-pc-windows-msvc` | `.zip` |

Linux uses static musl rather than glibc. The normal dependency closure of
`slop-cli` is pure Rust (`serde_json`, `regress` and the workspace crates), so
there is no C-library dependency that would make musl packaging brittle. Static
musl costs some allocator performance but makes the short-lived CLI portable
across glibc and musl distributions. The build passes `+crt-static` explicitly
rather than relying on Rust's mutable musl default and links with the exact
toolchain's `rust-lld`; because the dependency closure has no C objects, no
distribution musl toolchain is needed. The workflow fails the Linux artifact if
`ldd` does not report a static binary. Windows ARM64 uses
GitHub's `windows-11-arm` hosted runner; Rust is pinned to 1.92.0 because
`aarch64-pc-windows-msvc` is a tier-1 host target there, and an exact toolchain
keeps releases repeatable.

Every matrix job performs the same sequence: build with release stripping, strip
the executable, stage it through `skill/scripts/rust/package-native.mjs`, verify
the manifest, smoke-test the exact staged executable, archive it, attest the
archive with GitHub build provenance, and upload it as a workflow artifact. The
smoke test runs `--version`, scans clean and intentionally violating fixtures,
blocks a violating `--pre-tool-native` payload without the POSIX launcher or a
Node supervisor, and exercises `--staged` inside a scratch git repository. The
release job then downloads all six artifacts, extracts each archive, verifies the packaged
manifest again, writes `SHA256SUMS.txt`, and uploads every asset to the release.

Release assets do not have workflow-artifact expiry. The per-run workflow
artifacts are only build intermediates and manual-test copies; GitHub artifact
retention still applies to them. The release is coordinated with `publish.yml`:
if that workflow created the release first, the native workflow appends its
native-binary notes; otherwise it creates the release itself.

## npm platform packages

The `npm-platform` matrix job in `native-artifacts.yml` downloads each native
workflow artifact after the corresponding build, extracts the archive, stages a
package with `skill/scripts/rust/package-npm.mjs`, and publishes
`@stop-ai-slop/<target>` with `npm publish --provenance`. Staging re-runs the
artifact verifier, so the executable digest, size and target header are checked
again immediately before packaging. `.github/scripts/publish-platform-npm.mjs`
also requires the exact archive name, a single archive root, a package version
equal to `package.json`, matching `os`/`cpu` fields, and exact synchronization
with the main package's `optionalDependencies`.

The publisher is idempotent: if `npm view @stop-ai-slop/<target>@<version>`
already returns that version, the job skips the publish and succeeds. Manual
`workflow_dispatch` runs never publish. With the default
`validate-platform-npm` input they perform the same extraction, verification,
staging and registry-shaped npm invocation, but pass `--dry-run`; use this to
test the mechanics from a reviewed ref without creating registry versions.

Publishing uses npm OIDC trusted publishing, not `NPM_TOKEN`. The job runs on a
GitHub-hosted Ubuntu runner with `id-token: write` and the npm registry
configured by `actions/setup-node`, matching `publish.yml`. npm trusted
publishers are per package. For each of the six `@stop-ai-slop/<target>`
packages, configure: organization or user `WhiteBite`, repository
`stop-ai-slop`, workflow filename `native-artifacts.yml` (exactly this filename,
including case and extension), no environment unless one is deliberately added
to the workflow, and the allowed action `npm publish`.

npm cannot currently attach a trusted publisher to a package that does not
exist. Before the first native npm release, seed each empty package once while
authenticated as a maintainer with publish rights in the `@stop-ai-slop` scope:

```sh
for target in linux-x64 linux-arm64 darwin-x64 darwin-arm64 win32-x64 win32-arm64; do
  dir="$(mktemp -d)"
  (
    cd "$dir"
    npm init -y >/dev/null
    npm pkg set name="@stop-ai-slop/$target" version="0.0.0" license="MIT" publishConfig.access="public"
    npm publish
  )
  rm -rf "$dir"
done
```

Then add the trusted publisher in each new package's settings. A newly created
trusted publisher must complete its first successful publish within two days or
it expires, so perform this setup only when the first tag is imminent; expired
entries must be deleted and recreated. The real release workflow publishes the
actual versioned binary packages with provenance. The `0.0.0` versions are only
bootstrap placeholders and may be deprecated after the first real publish; the
main package never depends on them.

`publish.yml` orders the main package behind these exact platform versions. Its
npm job polls all six `@stop-ai-slop/<target>@<version>` package versions for
up to 55 minutes before publishing `stop-ai-slop`. If the wait times out, the
main package is deliberately left unpublished; fix or rerun the native workflow
and then rerun `publish.yml`. This favors correct platform-first ordering over
a partially native release. If an operational exception ever publishes the main
package first, fresh installs still work through the loud Node fallback, but
that is the failure mode this ordering exists to avoid.

## Artifact layout and verification

Release assets are named:

```text
stop-ai-slop-<version>-linux-x64.tar.gz
stop-ai-slop-<version>-linux-arm64.tar.gz
stop-ai-slop-<version>-darwin-x64.tar.gz
stop-ai-slop-<version>-darwin-arm64.tar.gz
stop-ai-slop-<version>-win32-x64.zip
stop-ai-slop-<version>-win32-arm64.zip
SHA256SUMS.txt
```

Each archive contains one top-level directory, for example
`stop-ai-slop-linux-x64/`, with the executable and `manifest.json`. The manifest
records schema, project version, target label, filename, size and SHA-256 of the
**binary**. `SHA256SUMS.txt` instead hashes the release **archives**. These are
different digests and must not be interchanged.

After downloading every archive and `SHA256SUMS.txt` for a release, verify the
archive checksums:

```sh
gh release download <tag> --repo WhiteBite/stop-ai-slop --pattern 'stop-ai-slop-*' --pattern SHA256SUMS.txt
sha256sum -c SHA256SUMS.txt
```

On macOS, use `shasum -a 256 -c SHA256SUMS.txt`. On Windows, compare
`Get-FileHash <archive> -Algorithm SHA256` with the matching line. Verify the
archive's provenance before extracting it as a trusted artifact:

```sh
gh attestation verify stop-ai-slop-<version>-linux-x64.tar.gz \
  --repo WhiteBite/stop-ai-slop \
  --signer-workflow WhiteBite/stop-ai-slop/.github/workflows/native-artifacts.yml \
  --source-ref refs/tags/<tag> \
  --source-digest <independently-reviewed-full-commit-sha> \
  --deny-self-hosted-runners
```

Stop on any error or unsupported CLI flag. Provenance says which workflow and
source produced the archive; it does not prove the code is safe, reproducible or
compatible with the host. Review the tagged source and workflow independently.
The commit and ref must not be chosen solely from release metadata.

Extract the archive, then run the packager's structural verification:

```sh
tar -xzf stop-ai-slop-<version>-linux-x64.tar.gz
node skill/scripts/rust/package-native.mjs verify stop-ai-slop-linux-x64
```

Use `Expand-Archive` for Windows zip files. `verify` checks the manifest shape,
project version, target label, file size, SHA-256 and a basic ELF, thin Mach-O or
PE architecture header. It rejects symlinks and extra files. A manifest digest is
not authentication by itself: an attacker who can replace the binary can replace
the manifest. Its trust comes from verifying the exact archive first.

## Explicit install

The installer deliberately requires the caller to supply the binary digest
independently of the manifest. After verifying and extracting the archive, hash
the binary you will install:

```sh
DIGEST=$(node -e 'const fs=require("fs"),c=require("crypto"); console.log(c.createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex"))' stop-ai-slop-linux-x64/stop-ai-slop)
mkdir -p "$HOME/.local/lib/stop-ai-slop"
node skill/scripts/rust/package-native.mjs install stop-ai-slop-linux-x64 "$DIGEST" "$HOME/.local/lib/stop-ai-slop/native-<version>"
export STOP_AI_SLOP_NATIVE_BIN="$HOME/.local/lib/stop-ai-slop/native-<version>/stop-ai-slop"
```

Run the installer from the matching trusted JavaScript kit. It verifies the
artifact again, requires the supplied lowercase digest, rehashes copied bytes,
checks platform and architecture, restores POSIX execute permission, and refuses
to overwrite an existing installation. Keep downloaded and installed files away
from other writers during verification and installation; the filesystem checks
are not race-free. Removing `STOP_AI_SLOP_NATIVE_BIN` makes the POSIX launcher
use Node again. No automatic update or rollback mechanism is provided.

## Unsigned-binary friction

The release binaries are **unsigned**. They do not carry Apple Developer ID
signing, notarization or a Windows Authenticode certificate. This is a real user
cost, not a cosmetic warning:

- macOS may quarantine or block the executable through Gatekeeper. After
  checksum and provenance verification, remove quarantine from the extracted
  binary with `xattr -d com.apple.quarantine <path-to-stop-ai-slop>`, or install
  it through a trusted local process that does not propagate quarantine.
- Windows SmartScreen may warn about the download or executable. After
  verification, use `Unblock-File` on the archive or extracted executable in
  PowerShell, or choose `More info` then `Run anyway` if Windows prompts.

Do not bypass either control before verifying the exact bytes. Neither checksums
nor attestations replace OS code signing, and neither OS warning is a meaningful
audit of the build.

The workflow has a marked signing injection point immediately after stripping
and before packaging. Adding `codesign`/notarization or `signtool` there requires
no restructuring: the package manifest, archive checksum and build provenance
will describe the signed bytes automatically. Signing after packaging would
invalidate every downstream digest and is therefore intentionally not the
extension shape.

## Local staging

The local packaging contract is unchanged:

```sh
cargo build -p slop-cli --release --locked
mkdir -p dist/native
node skill/scripts/rust/package-native.mjs stage target/release/stop-ai-slop linux-x64 dist/native/linux-x64
node skill/scripts/rust/package-native.mjs verify dist/native/linux-x64
```

`stage` requires a new output directory. Supported labels are `linux-x64`,
`linux-arm64`, `darwin-x64`, `darwin-arm64`, `win32-x64` and `win32-arm64`.
Universal Mach-O is not accepted. Local staging is useful for packaging tests,
but it has no provenance: prefer a verified release archive for installation.
