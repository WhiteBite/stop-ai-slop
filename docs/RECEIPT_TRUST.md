# Receipt trust model

The `--verify` receipt is an unkeyed local checksum. Anyone able to change
the receipt can recompute its digest, and a verification command can also
alter the project or receipt. Treat it as an accidental-drift indicator,
**not proof of a run, identity, or security authorization**.

The experimental v2 signed-receipt machinery (`--attest*`, keyrings and
challenge stores) was removed before release. No supported consumer should
depend on it; the Node and native receipt paths are both v1-only.

## What v1 binds

- the exact command string recorded by the caller;
- the observed exit code, duration and a bounded sanitized output tail;
- a SHA-256 digest of the receipt fields;
- a workspace tree hash over regular files, with the documented skip list and
  read limits;
- file count and creation time.

`--check-receipt` recomputes the digest and workspace hash and fails closed
on malformed JSON, digest mismatch, expiry, future timestamps, unexpected
file types, oversized input, or a later workspace edit. The hash binds file
contents at verification time. It does not bind the person or machine that
ran the command.

## Operational consequences

- Use receipts to catch accidental drift between a test run and a final
  answer.
- Do not use them as audit evidence across trust boundaries.
- Keep verification commands meaningful and scoped; a weak command produces a
  valid but weak receipt.
- Treat the verifier host, working tree and command environment as trusted.
  There is no sandbox or remote attestation boundary here.

Acceptance coverage lives in `tests/receipt/`, especially
`tests/receipt/test.mjs`, `tests/receipt/oversize.mjs`,
`tests/receipt/process.mjs`, and the native receipt tests.
