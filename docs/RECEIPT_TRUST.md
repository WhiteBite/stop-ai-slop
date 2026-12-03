# Receipt trust model: design proposal, not implemented

A v1 `--verify` receipt is an unkeyed local checksum. Anyone able to change the
receipt can recompute its digest; a verification command can also alter the
project or receipt. Treat it as an accidental-drift indicator, **not proof of a
run, identity, or security authorization**. Existing behavior and filesystem
limitations are documented in `docs/V4_REMAINING.md`.

## Goal and threat boundary

An independent consumer wants evidence that a specific trusted verifier ran a
specific command against a specific input snapshot and observed a particular
exit status. Assume a malicious change author can edit repository files,
configs, tests and the v1 receipt; can choose and run commands with the local
user's privileges; and can attempt to replay old evidence. The consumer's trust
policy, challenge and verifier identity must be outside that author's control.
If the verifier, its signing authority, the host/runner or trust policy is
compromised, signatures cannot make its statement true.

## Candidate protocol to evaluate

1. The consumer selects a protected verifier identity and reviewed policy out
   of band, and creates a fresh unpredictable, single-use challenge. It does
   not accept trust roots, command selection or a source revision merely
   because they appear in a repository or downloaded receipt.
2. A verifier obtains an immutable input snapshot by a trusted procedure. The
   statement must specify the snapshot algorithm and every covered component,
   including whether untracked files, submodules, symlinks, dependencies and
   generated files are included. A commit ID alone does not describe a dirty
   workspace or prove the checkout was faithful.
3. The verifier executes the approved command in a controlled environment,
   separates test code from credentials/signing authority, captures the actual
   process result, and records a digest of the bounded output and environment
   identity. Tests can require network, mutate files, spawn descendants or
   produce nondeterministic results; isolation, timeout, output limits and
   process cleanup need explicit engineering and adversarial tests. Merely
   setting a temporary working directory is not a sandbox.
4. Only the trusted verifier (not the tested process) issues a signed statement
   with an explicit schema/version, snapshot identity, command and arguments,
   verifier identity, environment/policy version, result, challenge, issuance
   time and relevant limitations. Use a vetted serialization and signing format;
   do not implement ad hoc JSON canonicalization or claim an HMAC shared with
   the checked process provides separation.
5. The consumer verifies cryptographic identity and policy, the exact expected
   snapshot and command, expiry and challenge, and one-time challenge use.
   Missing data, ambiguous encodings, signature errors, clock uncertainty,
   untrusted identities or failed execution must fail closed. Replay prevention
   requires trusted consumer-side state or an equivalent external mechanism.

A protected CI or remote attestation service could be a candidate issuer, but a
workflow controlled by the change author, a key exposed to its tests, or a
manifest digest downloaded with the artifact is not independent proof. GitHub
artifact provenance verifies a particular build statement under its own policy;
it is not automatically a test-result attestation. Evaluate runner, dependency,
workflow-ref, signing and approval trust separately.

## Required acceptance tests before implementation is trusted

- Reject unsigned or modified statements, wrong signer, schema, policy,
  snapshot, command, result or expired timestamp, as well as unknown keys and
  invalid encodings; never silently fall back to v1 as equivalent evidence.
- Reject duplicate/reused challenges and evidence from another repository,
  revision, environment or unapproved workflow ref. Test concurrent challenge
  consumption and crash recovery.
- Test adversarial commands trying to read signing credentials, forge outputs,
  alter the snapshot, escape or survive timeout, and make changes outside the
  working directory. Document all mechanisms that do not resist such attempts.
- Test trust-root rotation/revocation, unavailable verifier and offline behavior;
  measure runtime, service and operational cost. Confirm that users can inspect
  exactly what was and was not checked.

This proposal makes no claim that such a service, a sandbox, a signature
verifier or reliable proof of test quality exists today. SEC-01 in
`docs/BACKLOG.md` remains open until a design is reviewed, implemented and
validated against these boundaries.
