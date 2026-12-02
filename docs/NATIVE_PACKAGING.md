# Experimental native artifact staging

This is local release preparation, **not a native release**. No binary is
published by this tool and the npm package still uses Node by default.

Build the native executable with the desired Rust toolchain and target. For a
local Linux x64 build, for example:

```sh
cargo build -p slop-cli --release --locked
mkdir -p dist/native
node skill/scripts/rust/package-native.mjs stage target/release/stop-ai-slop linux-x64 dist/native/linux-x64
node skill/scripts/rust/package-native.mjs verify dist/native/linux-x64
```

`stage` requires a new output directory and refuses to overwrite an existing
one. Supported target labels are `linux-x64`, `linux-arm64`, `darwin-x64`,
`darwin-arm64`, `win32-x64`, and `win32-arm64`. The input is a regular binary,
not a symlink. The tool checks its basic ELF, thin Mach-O or PE header and
architecture, copies it with executable permissions on POSIX, and writes a
manifest containing the target, declared project version, byte count and
SHA-256 digest. `verify` checks the directory layout, header, version field,
size and digest; it refuses symlinks and extra files. The local test executes
the staged binary and checks tampering and target mismatches.

These checks are **not authentication**: anyone able to replace the binary can
also replace the manifest. Header matching does not prove target OS/ABI, build
provenance, code identity or binary version; the version is taken from the
packaging project. Filesystem checks are not race-free. Release packaging still
needs trusted build provenance, signatures/attestation, distribution, security
review and platform validation. macOS/Windows staging tests are configured in
CI but their results have not been confirmed here. Universal Mach-O binaries
are not accepted. The artifact contains only the binary, not the JS kit or the
POSIX fallback launcher; see `V4_REMAINING.md` for the opt-in hook setup.
