# Node zlib source subset

These files are copied without modification from `deps/zlib/` at Node.js
`v22.22.3`, commit `fdfa0ff0dbaf0fbf4d7d6d89a2ab807f3177fa5c`:
https://github.com/nodejs/node/tree/fdfa0ff0dbaf0fbf4d7d6d89a2ab807f3177fa5c/deps/zlib

Node vendors the Chromium-modified zlib implementation. See `README.chromium`
and `LICENSE`; `CHROMIUM-LICENSE` is the Chromium BSD license (from
https://github.com/chromium/chromium/blob/main/LICENSE). Copyright and notices in the source files are preserved. Only
files required for raw deflate are included. The surrounding build and wrapper
are project code. This experimental copy is opt-in and must be reviewed for
security updates when the Node pin changes. `manifest.json` records SHA-256
hashes of the copied files; `skill/scripts/rust/check-node-zlib.mjs` checks them
offline. It is not a runtime Node dependency.

For a separate comparison against Git objects in an independently obtained local
Node repository, run `node skill/scripts/rust/check-node-zlib-upstream.mjs
/path/to/node-repository`. The repository must contain the pinned commit and
all 17 relevant blobs locally; lazy fetching is disabled. This comparison checks
17 files from `deps/zlib`; `CHROMIUM-LICENSE` is checked only against the local
manifest, not against a pinned Chromium commit. GitHub's API reported the Node
v22.22.3 annotated tag as verified and pointing at the recorded commit, and the
17 Node files matched on 2026-11-29. Neither this comparison nor GitHub's
verification independently establishes the signing key's trust, the complete
supply chain, the Chromium license provenance, or security of the code.
