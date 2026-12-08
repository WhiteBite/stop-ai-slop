# Experimental native rhythm: version and security policy

The `node-deflate` backend is opt-in and is not the default native build. Its
vendored compressor is pinned to the Node source commit and per-file hashes in
`crates/slop-prose/vendor/node-zlib/manifest.json`, not to an interchangeable
system zlib. The pin is provenance and integrity evidence, not proof that the
code is secure or identical to every Node runtime. Windows disables SIMD in this
copy. The supported comparison matrix for this experiment is the Node 18, 20
and 22 jobs on the Linux, macOS and Windows runners in `slop.yml`; it is not a
claim about untested versions, architectures or inputs.

## Release and maintenance rules

- Before distributing a build with this feature, a maintainer must review
  relevant Node, Chromium/zlib and zlib security advisories and upstream source
  changes since the pin, document the review and its date, and evaluate whether
  the compiled subset is affected. An unreviewed or potentially applicable
  issue blocks feature-enabled distribution; absence of an advisory is not a
  security audit.
- Repeat that review for every feature-enabled release and whenever an upstream
  advisory, Node support-matrix change, compiler/platform change or vendored
  update can affect this code. `zlib-drift.yml` runs
  `skill/scripts/rust/check-node-zlib-drift.mjs` weekly: it hashes the vendored
  files against the newest release in the pinned major line and fails on drift.
  This detects upstream changes, not vulnerabilities; advisory review stays a
  maintainer duty and CI does not replace it.
- An affected published artifact must be withdrawn or replaced under the
  project's release process. Turning the feature off in a later build does not
  repair binaries already distributed. Do not advertise feature-enabled
  artifacts as safe while remediation is unresolved.
- Update the vendor pin deliberately from an identified upstream commit, retain
  and review license notices and local patches, regenerate file hashes, and
  inspect the diff. Run the integrity, tamper, symbol namespace, Rust feature,
  compression and CLI rhythm differential suites on the full matrix. Any length,
  finding, exit-status or failure-path mismatch is a blocker, not a reason to
  silently replace Node behavior with an approximate compressor.
- Node runtime upgrades and additional platforms require their own matrix run;
  adding a version to the table without passing it is not support. A finite
  corpus cannot establish universal equivalence. Keep native rhythm opt-in
  until broader review, release policy and compatibility evidence justify an
  explicit default-enable decision.

`tests/oracle/v2-prose-rhythm.json`, `skill/scripts/rust/test-node-deflate.mjs`
and `skill/scripts/rust/test-native-rhythm.mjs` describe the current corpus and
comparison surfaces. These tests do not independently verify upstream source
provenance, detect every security issue or provide real-client validation.
