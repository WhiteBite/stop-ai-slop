# Receipt trust model

Two receipt formats exist. The v1 `--verify` receipt is an unkeyed local
checksum: anyone able to change the receipt can recompute its digest, and a
verification command can also alter the project or receipt. Treat it as an
accidental-drift indicator, **not proof of a run, identity, or security
authorization**.

The v2 trusted receipt (`--verify --attest`, Node implementation only) is an
Ed25519-signed statement issued by a verifier identity the consumer trusts
out of band. It binds a specific command, its observed exit status, a
workspace snapshot digest, a consumer-issued single-use challenge, a policy
id/version, validity window and verifier identity. Verification is offline:
`--check-receipt --trusted-keyring <file> --challenge-store <dir>` re-checks
the signature, key validity/revocation, verifier binding, policy, command,
expiry, snapshot and challenge consumption, and fails closed on any mismatch.
Verifier binding is enforced two ways: `envelope.keyId` must equal
`statement.verifier.keyId`, and the keyring entry's `verifierId` must equal
`statement.verifier.id` — in a multi-verifier keyring a holder of any one
non-revoked key cannot forge a receipt claiming another verifier's identity.
Consumers can additionally pin the expected identity with
`--expect-verifier <id>` and `--expect-key-id <id>`. The native
(`crates/slop-cli`) receipt path remains v1-only; there is no Rust parity for
the v2 protocol yet.

## Protocol (v2)

- Statement fields (exact key set, unknown fields rejected): `v:2`,
  `kind:"stop-ai-slop-verification"`, `challenge` (64-hex nonce),
  `issuedAt`/`expiresAt` (strict ISO-8601 UTC), `policy:{id,version}`,
  `verifier:{id,keyId,alg:"Ed25519"}`, `command:{cmd,shell:true}`,
  `environment:{platform,arch,node,shell}`, `snapshot`, `result`.
- `snapshot` declares `algorithm:"workspace-tree-v1"` (the same bounded
  `hashWorkspaceTree` walk as v1: regular files only, sorted relative paths,
  SHA-256 per file, `node_modules`/`.git`/`.stop-ai-slop`/CLI skip segments
  excluded, 4 MiB/file, 256 MiB and 10000-entry/64-depth limits), plus
  `treeHash`, `fileCount`, sorted unique `excludePaths`, and explicit
  coverage tokens: `covers:["workspace-regular-files"]` (dirty and untracked
  files are included because the walk covers the working tree, not a commit),
  `dependencies:"excluded"` (dependency directories are NOT covered — a
  changed `node_modules` does not invalidate the receipt), and
  `submodules:"contents-hashed"` (a submodule's working files are hashed like
  normal files; its `.git` pointer file is included, nested `.git`
  directories are skipped).
- `result` records `exitCode`, `durationMs`, `timedOut:false` (a timed-out or
  supervisor-aborted run produces no statement at all — `runCommand` rejects
  and the receipt stays at the pending marker), `outputDigest` (SHA-256 of
  `stdout + "\n" + stderr`, bounded to 8 MiB by the supervisor) and a
  sanitized 10-line `outputTail`.
- The signed bytes are `"stop-ai-slop-trusted-receipt-v2\0" + canonicalJson`
  where canonicalJson is a strict deterministic serialization (sorted keys,
  no non-finite numbers, no lone surrogates/NUL). The envelope is
  `{keyId, signature, statement}` with a base64url Ed25519 signature.
- Keys are OKP/Ed25519 JWK. The trusted keyring is a consumer-held JSON file
  `{version:1, keys:{<keyId>:{alg,verifierId,publicKey,notBefore,notAfter,
  revoked}}}`; `notBefore`/`notAfter` bound key validity, `revoked` kills a
  key. Rotation = add the new key, revoke or expire the old one. The private
  key file (`--attest-key`) is separate from the keyring and is never written
  into the workspace.
- Challenges live in a consumer-side store directory (`--issue-challenge
  --challenge-store <dir>`): each challenge is a random 32-byte nonce with an
  expiry record; consumption is an atomic `O_EXCL` claim file, so concurrent
  verifiers cannot spend one challenge twice and a crash leaves the claim in
  place (fail closed). `--check-receipt` consumes the challenge only when
  every other check (signature, key, verifier binding, policy, command, time
  and snapshot) has passed, so a receipt that fails any check cannot burn a
  valid challenge; without `--challenge-store` verification fails.

`excludePaths` is signer-chosen: the verifier's `.stop-ai-slop.yaml` decides
which paths the snapshot walk skips, so a receipt can legitimately attest a
tree narrower than the consumer's full working copy — files under excluded
paths are not hashed and later edits there do not invalidate the receipt. The
statement records the exclusion list verbatim (sorted, unique), and
`--check-receipt` does not accept a separate `--expect-exclude-paths` flag:
consumers pin expected coverage through their own `.stop-ai-slop.yaml`
`excludePaths`, which `cmdCheckReceipt` passes as `expected.excludePaths`.
Verification recomputes the tree hash under the *statement's* exclusions but
compares the list against the *consumer's* config, so a receipt signed with a
different (wider or narrower) exclusion set fails with
`snapshot.excludePaths mismatch`. A consumer that wants full-tree coverage
must keep its `excludePaths` empty and treat any non-empty statement list as a
rejection — the protocol cannot distinguish "legitimately excluded build
output" from "signer quietly skipped the file that mattered".

## What is and is not proven

The signature proves that the holder of the verifier private key produced this
exact statement. It does not prove the command was meaningful, that tests
passed for the right reasons, or that the verifier host was uncompromised.
The snapshot binds file contents at hash time; a command that mutates the
tree is attested against the post-run tree, and any later edit invalidates
the receipt. Process cleanup (process-group kill, `taskkill /T` on Windows)
is best-effort: a deliberately detached descendant can outlive the verified
command on POSIX, and the tested command runs with the verifier's user
privileges — there is no sandbox. Key isolation relies on the signer seam:
`attestCommand` accepts any `{alg:"Ed25519", keyId, sign}` object, so an
HSM/KMS/remote signer keeps key material away from the tested command; the
local file signer and the `--dev-keygen` dev issuer are for development and
tests only.

## Still required externally (SEC-01 remainder)

- Real key custody: an HSM, KMS or remote signing service holding the
  production verifier key; the repo ships only the dev-key issuer.
- A policy owner: who may issue challenges, approve `policy.id@version`
  values, and operate the challenge store (today it is a local directory —
  adequate for a single consumer, not for multi-party use).
- Independent infrastructure for the challenge store if replay protection
  must span machines (the local `O_EXCL` claim only serializes one host).
- Native (Rust) parity for `--verify --attest` / trusted `--check-receipt`,
  or an explicit decision that v2 stays Node-only.
- Revocation freshness for offline consumers: `notAfter` bounds staleness
  but cannot communicate a fresh revocation without an updated keyring.

## Acceptance coverage

`tests/receipt/trusted.mjs` covers: valid round-trip, forged/modified
statements and signatures, verifier-binding attacks (a key attesting under
another verifier's id, `envelope.keyId` vs `statement.verifier.keyId`
mismatch, keyring `verifierId` mismatch), unknown/revoked/not-yet-valid/expired keys,
policy/command/verifier/exit-code/challenge expectation mismatches, replay
(single and concurrent consumption), expired and unknown challenges,
snapshot mutation (added, deleted, modified files), nonzero exit recording,
timeout leaving only the pending marker, surviving-descendant cleanup,
private-key absence from the envelope, malformed/duplicate-key/ambiguous
JSON, lone-surrogate and unknown-field fail-closed behavior, key rotation
and revocation, missing store/root fail-closed paths, and a CLI end-to-end
(`--dev-keygen`, `--issue-challenge`, `--verify --attest`,
`--check-receipt --trusted-keyring`).
