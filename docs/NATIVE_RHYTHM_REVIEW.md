# Native rhythm: preliminary upstream review

As of 2026-11-29, this is **incomplete** and does not authorize distribution
with `node-deflate` enabled. It records leads for the review required by
[NATIVE_RHYTHM_POLICY.md](NATIVE_RHYTHM_POLICY.md), not a security audit.

## Scope and provenance

The Node v22.22.3 [pinned commit](https://github.com/nodejs/node/tree/fdfa0ff0dbaf0fbf4d7d6d89a2ab807f3177fa5c/deps/zlib)
contains a Chromium-modified zlib subset. GitHub reported the Node annotated
tag as verified, and 17 files were compared byte-for-byte with GitHub's contents
API at that commit. The separate Chromium license is not part of that comparison.
See the vendor `PROVENANCE.md` for the repeatable local-Git comparison and its
trust limitations.

The build compiles `deflate.c`, `trees.c`, `adler32.c`, `crc32.c`, `zutil.c`
and `cpu_features.c` plus the wrapper. The wrapper initializes raw deflate,
finishes compression and ends the stream; it does not explicitly invoke
`deflatePrime` or reset an active stream. `deflateInit2` does indirectly call
`deflateReset` and `deflateResetKeep` during initialization. This limited
call inspection does not establish safety of all reachable deflate paths,
compiler configurations or optimized code.

## Leads and limitations

- [zlib 1.4 release notes](https://github.com/madler/zlib/releases/tag/v1.4)
  describe security fixes for repeated `deflatePrime` calls and mid-stream
  `deflateResetKeep`. Both functions exist in the vendored code, but the
  wrapper does not explicitly call them in those sequences. Further analysis of
  Chromium's fork and all reachable paths is needed; this is not a finding that
  the compressor is unaffected.
- The same release contains other security and deflate fixes. Node main has
  since updated its zlib, for example [1.4 on 2026-11-24](https://github.com/nodejs/node/commit/49918c74aaa1f7671dd87e9e221557062f045e46).
  The changes since the pin have **not** been exhaustively reviewed or ported.
- [CVE-2022-37434](https://github.com/advisories/GHSA-cfmr-vrgj-vqwv)
  concerns inflate header handling; [CVE-2023-45853](https://github.com/advisories/GHSA-mq29-j5xf-cjwr)
  concerns MiniZip; [CVE-2026-22184](https://github.com/advisories/GHSA-7687-3v4j-49fr)
  concerns untgz; and [CVE-2026-85091](https://github.com/advisories/GHSA-g5fp-32jq-cfw2)
  concerns nonblocking gzwrite. The affected implementations are not in the
  compiled file list above; this is a scope observation, not a broad assurance.
- [CVE-2023-6992](https://github.com/cloudflare/zlib/security/advisories/GHSA-vww9-j87r-4cqh)
  concerns Cloudflare's fork, not automatically Chromium's. Whether analogous
  behavior exists in this pinned fork has not been fully analyzed.

A complete review must cover relevant Node, Chromium and upstream changes and
advisories, confirm the Chromium license provenance, assess affected paths and
platforms, resolve any applicable issues, and establish ongoing monitoring.
