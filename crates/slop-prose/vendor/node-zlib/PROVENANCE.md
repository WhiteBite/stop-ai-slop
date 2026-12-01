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
