import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign as cryptoSign, verify as cryptoVerify } from "node:crypto"
import { closeSync, constants, lstatSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { performance } from "node:perf_hooks"
import { TextDecoder } from "node:util"
import { hashWorkspaceTree, checkReceiptWriteTarget, checkPendingReceipts, writeReceipt, readReceiptBytes } from "./receipt.mjs"
import { parseUnambiguousJson } from "../../gate/json.mjs"
import { validUnicodeStrings } from "../../runtime/unicode-strings.mjs"
import { sanitizeQuotedSnippet } from "../../runtime/report.mjs"
import { runCommand } from "./command-process.mjs"

// v2 trusted receipts are Ed25519 statements; the native --verify path stays v1-checksum only.
export const TRUSTED_RECEIPT_REL = ".stop-ai-slop/trusted-receipt.json"
export const TRUSTED_DOMAIN = "stop-ai-slop-trusted-receipt-v2\0"
const STATEMENT_KIND = "stop-ai-slop-verification"
const SNAPSHOT_ALGORITHM = "workspace-tree-v1"
const PENDING_RECEIPT = '{"version":0,"status":"trusted verification in progress or interrupted"}\n'
const SIGNATURE_RE = /^[A-Za-z0-9_-]{86}$/
const CHALLENGE_RE = /^[a-f0-9]{64}$/
const ID_RE = /^[\x21-\x7e]{1,128}$/
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const CLOCK_SKEW_MS = 60000
const MAX_KEYRING_ENTRIES = 256
const MAX_CHALLENGE_TTL_MS = 24 * 60 * 60 * 1000
const MAX_STORE_ENTRIES = 8192

function canonicalJson(value, path = "$") {
  if (value === null) return "null"
  const type = typeof value
  if (type === "boolean") return value ? "true" : "false"
  if (type === "number") {
    if (!Number.isFinite(value)) throw new Error(`non-finite number at ${path}`)
    return JSON.stringify(value)
  }
  if (type === "string") {
    if (!validUnicodeStrings(value) || value.includes("\0")) throw new Error(`invalid string at ${path}`)
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    if (value.length > 10000) throw new Error(`array too large at ${path}`)
    return `[${value.map((item, i) => canonicalJson(item, `${path}[${i}]`)).join(",")}]`
  }
  if (type === "object") {
    const keys = Object.keys(value).sort()
    if (keys.length > 1000) throw new Error(`object too large at ${path}`)
    const parts = keys.map((key) => {
      if (!validUnicodeStrings(key) || key.includes("\0")) throw new Error(`invalid object key at ${path}`)
      return `${JSON.stringify(key)}:${canonicalJson(value[key], `${path}.${key}`)}`
    })
    return `{${parts.join(",")}}`
  }
  throw new Error(`unsupported JSON value at ${path}`)
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function exactKeys(value, keys) {
  if (!isPlainObject(value)) return false
  const own = Object.keys(value)
  return own.length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
}

function isSafeInt(value) {
  return Number.isSafeInteger(value)
}

function isHex64(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value)
}

function isIso(value) {
  if (typeof value !== "string" || !ISO_RE.test(value)) return false
  const time = Date.parse(value)
  return Number.isFinite(time) && new Date(time).toISOString() === value
}

function isId(value) {
  return typeof value === "string" && ID_RE.test(value)
}

const SNAPSHOT_KEYS = ["algorithm", "covers", "dependencies", "excludePaths", "fileCount", "submodules", "treeHash"]
const COMMAND_KEYS = ["cmd", "shell"]
const RESULT_KEYS = ["durationMs", "exitCode", "outputDigest", "outputTail", "timedOut"]
const ENVIRONMENT_KEYS = ["arch", "node", "platform", "shell"]
const POLICY_KEYS = ["id", "version"]
const VERIFIER_KEYS = ["alg", "id", "keyId"]
const STATEMENT_KEYS = ["challenge", "command", "environment", "expiresAt", "issuedAt", "kind", "policy", "result", "snapshot", "v", "verifier"]
const ENVELOPE_KEYS = ["keyId", "signature", "statement"]
const KEYRING_ENTRY_KEYS = ["alg", "notAfter", "notBefore", "publicKey", "revoked", "verifierId"]
const KEYRING_FILE_KEYS = ["keys", "version"]
const KEY_FILE_KEYS = ["alg", "keyId", "privateKey", "version"]
const JWK_PUBLIC_KEYS = ["crv", "kty", "x"]
const JWK_PRIVATE_KEYS = ["crv", "d", "kty", "x"]

function jwkPublicFields(jwk) {
  return isPlainObject(jwk) && jwk.kty === "OKP" && jwk.crv === "Ed25519" &&
    typeof jwk.x === "string" && /^[A-Za-z0-9_-]{43}$/.test(jwk.x)
}

function validPublicJwk(jwk) {
  return exactKeys(jwk, JWK_PUBLIC_KEYS) && jwkPublicFields(jwk)
}

function validPrivateJwk(jwk) {
  return exactKeys(jwk, JWK_PRIVATE_KEYS) && jwkPublicFields(jwk) && typeof jwk.d === "string" && /^[A-Za-z0-9_-]{43}$/.test(jwk.d)
}

function statementShapeFailures(statement) {
  if (!exactKeys(statement, STATEMENT_KEYS)) return ["statement has missing or unknown fields"]
  const failures = []
  const fail = (reason) => failures.push(reason)
  if (statement.v !== 2 || statement.kind !== STATEMENT_KIND) fail("unsupported statement version or kind")
  if (typeof statement.challenge !== "string" || !CHALLENGE_RE.test(statement.challenge)) fail("challenge is not a 32-byte hex nonce")
  if (!isIso(statement.issuedAt) || !isIso(statement.expiresAt)) fail("issuedAt/expiresAt must be strict ISO-8601 UTC")
  const snapshot = statement.snapshot
  if (!exactKeys(snapshot, SNAPSHOT_KEYS)) fail("snapshot has missing or unknown fields")
  else {
    if (snapshot.algorithm !== SNAPSHOT_ALGORITHM) fail(`unsupported snapshot algorithm ${sanitizeQuotedSnippet(String(snapshot.algorithm), 40)}`)
    if (!isHex64(snapshot.treeHash)) fail("snapshot treeHash must be 64 lowercase hex chars")
    if (!isSafeInt(snapshot.fileCount) || snapshot.fileCount < 0) fail("snapshot fileCount must be a non-negative integer")
    if (!Array.isArray(snapshot.covers) || snapshot.covers.length !== 1 || snapshot.covers[0] !== "workspace-regular-files") fail("snapshot coverage is not the declared workspace-regular-files set")
    if (snapshot.dependencies !== "excluded") fail("snapshot must declare dependencies=excluded")
    if (snapshot.submodules !== "contents-hashed") fail("snapshot must declare submodules=contents-hashed")
    if (!Array.isArray(snapshot.excludePaths) || snapshot.excludePaths.some((p) => typeof p !== "string" || p.length === 0 || p.includes("\0"))) {
      fail("snapshot excludePaths must be an array of nonempty strings")
    } else {
      const sorted = [...snapshot.excludePaths].sort()
      if (sorted.some((p, i) => p !== snapshot.excludePaths[i]) || new Set(snapshot.excludePaths).size !== snapshot.excludePaths.length) fail("snapshot excludePaths must be sorted and unique")
    }
  }
  const command = statement.command
  if (!exactKeys(command, COMMAND_KEYS)) fail("command has missing or unknown fields")
  else {
    if (typeof command.cmd !== "string" || command.cmd.trim() === "" || Buffer.byteLength(command.cmd, "utf8") > 64 * 1024) fail("command.cmd must be a nonempty string up to 64 KiB")
    if (command.shell !== true) fail("command.shell must be true")
  }
  const result = statement.result
  if (!exactKeys(result, RESULT_KEYS)) fail("result has missing or unknown fields")
  else {
    if (!isSafeInt(result.exitCode)) fail("result.exitCode must be an integer")
    if (!isSafeInt(result.durationMs) || result.durationMs < 0) fail("result.durationMs must be a non-negative integer")
    if (result.timedOut !== false) fail("result.timedOut must be false; timed-out runs are not attestable")
    if (!isHex64(result.outputDigest)) fail("result.outputDigest must be 64 lowercase hex chars")
    if (!Array.isArray(result.outputTail) || result.outputTail.length > 10 || result.outputTail.some((line) => typeof line !== "string")) fail("result.outputTail must be an array of at most 10 strings")
  }
  const environment = statement.environment
  if (!exactKeys(environment, ENVIRONMENT_KEYS)) fail("environment has missing or unknown fields")
  else {
    for (const key of ["platform", "arch", "node"]) {
      if (typeof environment[key] !== "string" || !ID_RE.test(environment[key])) fail(`environment.${key} must be a short printable string`)
    }
    if (environment.shell !== true) fail("environment.shell must be true")
  }
  const policy = statement.policy
  if (!exactKeys(policy, POLICY_KEYS) || !isId(policy.id) || !isId(policy.version)) fail("policy must be {id, version} printable strings")
  const verifier = statement.verifier
  if (!exactKeys(verifier, VERIFIER_KEYS)) fail("verifier has missing or unknown fields")
  else {
    if (verifier.alg !== "Ed25519") fail("verifier.alg must be Ed25519")
    if (!isId(verifier.id) || !isId(verifier.keyId)) fail("verifier id/keyId must be short printable strings")
  }
  return failures
}

function signingPayload(statement) {
  return Buffer.from(TRUSTED_DOMAIN + canonicalJson(statement), "utf8")
}

// Dev/test issuer only; production custody (HSM, KMS, remote signer) plugs in via the signer seam.
export function generateDevKeypair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519")
  const publicJwk = publicKey.export({ format: "jwk" })
  const privateJwk = privateKey.export({ format: "jwk" })
  const keyId = `ed25519-${createHash("sha256").update(publicJwk.x, "base64url").digest("hex").slice(0, 16)}`
  return { keyId, publicKey: publicJwk, privateKey: privateJwk }
}

export function keyringEntry({ verifierId, publicKey, notBefore = null, notAfter = null, revoked = false }) {
  if (!isId(verifierId)) throw new Error("keyring verifierId must be a short printable string")
  if (!validPublicJwk(publicKey)) throw new Error("keyring publicKey must be an Ed25519 OKP JWK")
  if (notBefore !== null && !isIso(notBefore)) throw new Error("keyring notBefore must be strict ISO-8601 UTC or null")
  if (notAfter !== null && !isIso(notAfter)) throw new Error("keyring notAfter must be strict ISO-8601 UTC or null")
  if (typeof revoked !== "boolean") throw new Error("keyring revoked must be a boolean")
  return { alg: "Ed25519", verifierId, publicKey, notBefore, notAfter, revoked }
}

export function keyringJson(entries) {
  return { version: 1, keys: entries }
}

export function loadTrustedKeyring(path) {
  const bytes = readReceiptBytes(path)
  if (bytes.length > MAX_KEYRING_ENTRIES * 4096) throw new Error("trusted keyring exceeds size limit")
  const parsed = parseUnambiguousJson(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes))
  if (!exactKeys(parsed, KEYRING_FILE_KEYS) || parsed.version !== 1 || !isPlainObject(parsed.keys)) throw new Error("trusted keyring must be {version:1, keys:{...}}")
  const ids = Object.keys(parsed.keys)
  if (ids.length > MAX_KEYRING_ENTRIES) throw new Error("trusted keyring exceeds entry limit")
  const map = new Map()
  for (const keyId of ids) {
    if (!isId(keyId)) throw new Error(`invalid keyring key id ${sanitizeQuotedSnippet(keyId, 60)}`)
    const entry = parsed.keys[keyId]
    if (!exactKeys(entry, KEYRING_ENTRY_KEYS) || entry.alg !== "Ed25519" || !isId(entry.verifierId) || !validPublicJwk(entry.publicKey) ||
        (entry.notBefore !== null && !isIso(entry.notBefore)) || (entry.notAfter !== null && !isIso(entry.notAfter)) || typeof entry.revoked !== "boolean") {
      throw new Error(`invalid trusted keyring entry ${sanitizeQuotedSnippet(keyId, 60)}`)
    }
    map.set(keyId, entry)
  }
  return map
}

export function loadTrustedKeyFile(path) {
  const bytes = readReceiptBytes(path)
  const parsed = parseUnambiguousJson(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes))
  if (!exactKeys(parsed, KEY_FILE_KEYS) || parsed.version !== 1 || parsed.alg !== "Ed25519" || !isId(parsed.keyId) || !validPrivateJwk(parsed.privateKey)) {
    throw new Error("trusted key file must be {version:1, alg:Ed25519, keyId, privateKey(JWK)}")
  }
  return { keyId: parsed.keyId, privateKey: parsed.privateKey }
}

export function trustedKeyFileJson({ keyId, privateKey }) {
  if (!isId(keyId) || !validPrivateJwk(privateKey)) throw new Error("invalid trusted key file contents")
  return JSON.stringify({ version: 1, alg: "Ed25519", keyId, privateKey }, null, 2) + "\n"
}

// The tested command shares the verifier uid; only in-memory or remote signers keep key material out of its reach.
export function createLocalSigner({ keyId, privateKey }) {
  if (!isId(keyId) || !validPrivateJwk(privateKey)) throw new Error("invalid local signer key material")
  const keyObject = createPrivateKey({ key: privateKey, format: "jwk" })
  return {
    alg: "Ed25519",
    keyId,
    sign: async (payload) => cryptoSign(null, payload, keyObject).toString("base64url"),
  }
}

export function resolveTrustedReceiptPath(root, customPath = null) {
  const dir = resolve(root, ".stop-ai-slop")
  const target = resolve(root, customPath || TRUSTED_RECEIPT_REL)
  if (dirname(target) !== dir) throw new Error("trusted receipt must be a direct file inside .stop-ai-slop")
  return target
}

export async function attestCommand(opts = {}) {
  const { cmd, root, signer, challenge, policy, verifierId } = opts
  const excludePaths = opts.excludePaths ?? []
  const timeoutMs = opts.timeoutMs ?? 120000
  const validityMs = opts.validityMs ?? 24 * 60 * 60 * 1000
  if (typeof cmd !== "string" || !cmd.trim() || Buffer.byteLength(cmd, "utf8") > 64 * 1024) throw new Error("--attest requires a nonempty --cmd of at most 64 KiB")
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 1200000) throw new Error("attest timeout must be between 1 and 1200000 ms")
  if (!Number.isInteger(validityMs) || validityMs < 1000 || validityMs > MAX_CHALLENGE_TTL_MS) throw new Error("attest validity must be between 1000 and 86400000 ms")
  if (typeof challenge !== "string" || !CHALLENGE_RE.test(challenge)) throw new Error("attest requires a fresh --challenge 64-hex nonce from --issue-challenge")
  if (!isPlainObject(policy) || !isId(policy.id) || !isId(policy.version)) throw new Error("attest requires --attest-policy <id>@<version>")
  if (!isId(verifierId)) throw new Error("attest requires --attest-verifier <id>")
  if (!isPlainObject(signer) || signer.alg !== "Ed25519" || !isId(signer.keyId) || typeof signer.sign !== "function") throw new Error("attest requires an Ed25519 signer")
  const receiptPath = resolveTrustedReceiptPath(root, opts.receiptPath ?? null)
  const defaultPath = resolveTrustedReceiptPath(root)
  const paths = [...new Set([defaultPath, receiptPath])]
  mkdirSync(dirname(defaultPath), { recursive: true })
  if (!lstatSync(dirname(defaultPath)).isDirectory()) throw new Error(".stop-ai-slop must be a real directory")
  for (const path of paths) {
    checkReceiptWriteTarget(path)
    writeReceipt(path, PENDING_RECEIPT)
  }
  hashWorkspaceTree(root, excludePaths)
  const started = performance.now()
  const res = await runCommand(cmd, root, { timeoutMs, maxOutputBytes: 8 * 1024 * 1024, captureOutput: true, label: "--attest" })
  const durationMs = Math.max(0, Math.round(performance.now() - started))
  const checkPending = () => checkPendingReceipts(dirname(defaultPath), paths, PENDING_RECEIPT, "attestation")
  checkPending()
  const { treeHash, fileCount } = hashWorkspaceTree(root, excludePaths)
  checkPending()
  const combined = `${res.stdout ?? ""}\n${res.stderr ?? ""}`.trim()
  const tailLines = combined.split("\n").slice(-10).map((l) => sanitizeQuotedSnippet(l, 120)).filter(Boolean)
  const issuedMs = opts.now ?? Date.now()
  const statement = {
    v: 2,
    kind: STATEMENT_KIND,
    challenge,
    issuedAt: new Date(issuedMs).toISOString(),
    expiresAt: new Date(issuedMs + validityMs).toISOString(),
    policy: { id: policy.id, version: policy.version },
    verifier: { id: verifierId, keyId: signer.keyId, alg: "Ed25519" },
    command: { cmd: String(cmd), shell: true },
    environment: { platform: process.platform, arch: process.arch, node: process.version, shell: true },
    snapshot: {
      algorithm: SNAPSHOT_ALGORITHM,
      treeHash,
      fileCount,
      excludePaths: [...excludePaths].sort(),
      covers: ["workspace-regular-files"],
      dependencies: "excluded",
      submodules: "contents-hashed",
    },
    result: {
      exitCode: res.exitCode,
      durationMs,
      timedOut: false,
      outputDigest: createHash("sha256").update(`${res.stdout ?? ""}\n${res.stderr ?? ""}`, "utf8").digest("hex"),
      outputTail: tailLines,
    },
  }
  const signature = await signer.sign(signingPayload(statement))
  if (typeof signature !== "string" || !SIGNATURE_RE.test(signature)) throw new Error("signer returned a malformed Ed25519 signature")
  const envelope = { keyId: signer.keyId, signature, statement }
  writeReceipt(receiptPath, JSON.stringify(envelope, null, 2) + "\n")
  return { statement, envelope, receiptPath, exitCode: res.exitCode, stdout: res.stdout ?? "", stderr: res.stderr ?? "" }
}

export function readTrustedEnvelope(path) {
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readReceiptBytes(path))
  return parseUnambiguousJson(text)
}

function envelopeShapeFailures(envelope) {
  if (!exactKeys(envelope, ENVELOPE_KEYS)) return ["envelope has missing or unknown fields"]
  const failures = []
  if (!isId(envelope.keyId)) failures.push("envelope keyId must be a short printable string")
  if (typeof envelope.signature !== "string" || !SIGNATURE_RE.test(envelope.signature)) failures.push("envelope signature must be 86 base64url chars")
  if (!isPlainObject(envelope.statement)) failures.push("envelope statement must be an object")
  return failures
}

function keyWindowFailures(entry, now) {
  const failures = []
  if (entry.revoked) failures.push("signing key is revoked")
  if (entry.notBefore !== null && now < Date.parse(entry.notBefore)) failures.push("signing key is not yet valid")
  if (entry.notAfter !== null && now > Date.parse(entry.notAfter)) failures.push("signing key validity window has ended")
  return failures
}

function expectedFailures(statement, expected = {}) {
  const failures = []
  const eq = (name, actual, wanted) => {
    if (wanted === undefined) return
    const same = Array.isArray(wanted) || Array.isArray(actual) ? JSON.stringify(actual) === JSON.stringify(wanted) : actual === wanted
    if (!same) failures.push(`${name} mismatch: statement has ${JSON.stringify(actual)}, consumer expects ${JSON.stringify(wanted)}`)
  }
  eq("command.cmd", statement.command.cmd, expected.cmd)
  eq("policy.id", statement.policy.id, expected.policyId)
  eq("policy.version", statement.policy.version, expected.policyVersion)
  eq("challenge", statement.challenge, expected.challenge)
  eq("result.exitCode", statement.result.exitCode, expected.exitCode)
  eq("verifier.id", statement.verifier.id, expected.verifierId)
  eq("verifier.keyId", statement.verifier.keyId, expected.keyId)
  eq("snapshot.treeHash", statement.snapshot.treeHash, expected.snapshotTreeHash)
  if (expected.excludePaths !== undefined) {
    const sorted = [...expected.excludePaths].sort()
    eq("snapshot.excludePaths", statement.snapshot.excludePaths, sorted)
  }
  return failures
}

// Claims are O_EXCL files so concurrent verifiers cannot consume one challenge twice; a crash leaves the claim, failing closed.
export function issueChallenge(storeDir, { ttlMs = 300000, now = Date.now() } = {}) {
  if (typeof storeDir !== "string" || storeDir === "") throw new Error("challenge store requires a directory")
  if (!Number.isInteger(ttlMs) || ttlMs < 1000 || ttlMs > MAX_CHALLENGE_TTL_MS) throw new Error("challenge ttl must be between 1000 and 86400000 ms")
  const challengesDir = join(storeDir, "challenges")
  const claimsDir = join(storeDir, "claims")
  mkdirSync(challengesDir, { recursive: true })
  mkdirSync(claimsDir, { recursive: true })
  const id = randomBytes(32).toString("hex")
  const record = { version: 1, id, issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + ttlMs).toISOString() }
  const tmp = join(challengesDir, `.${id}.tmp`)
  writeFileSync(tmp, JSON.stringify(record) + "\n", { mode: 0o600 })
  renameSync(tmp, join(challengesDir, `${id}.json`))
  return { challenge: id, issuedAt: record.issuedAt, expiresAt: record.expiresAt }
}

function readChallengeRecord(storeDir, challenge) {
  const path = join(storeDir, "challenges", `${challenge}.json`)
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readReceiptBytes(path))
  return parseUnambiguousJson(text)
}

export function consumeChallenge(storeDir, challenge, { now = Date.now(), digest = null } = {}) {
  if (typeof challenge !== "string" || !CHALLENGE_RE.test(challenge)) throw new Error("invalid challenge nonce")
  const recordPath = join(storeDir, "challenges", `${challenge}.json`)
  const claimPath = join(storeDir, "claims", challenge)
  let record
  try {
    record = readChallengeRecord(storeDir, challenge)
  } catch {
    throw new Error("challenge is unknown to this consumer")
  }
  if (!exactKeys(record, ["expiresAt", "id", "issuedAt", "version"]) || record.version !== 1 || record.id !== challenge ||
      !isIso(record.issuedAt) || !isIso(record.expiresAt)) throw new Error("challenge record is malformed")
  if (now < Date.parse(record.issuedAt) - CLOCK_SKEW_MS) throw new Error("challenge issuedAt is in the future")
  if (now > Date.parse(record.expiresAt)) throw new Error("challenge expired")
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0)
  let fd
  try {
    fd = openSync(claimPath, flags, 0o600)
  } catch (error) {
    if (error?.code === "EEXIST") throw new Error("challenge already consumed")
    throw new Error(`cannot claim challenge: ${sanitizeQuotedSnippet(error.message, 120)}`)
  }
  try {
    writeSync(fd, JSON.stringify({ challenge, claimedAt: new Date(now).toISOString(), digest }) + "\n")
  } finally {
    closeSync(fd)
  }
  return { challenge, claimedAt: new Date(now).toISOString() }
}

// Best-effort cleanup of expired challenge state; entries younger than the max TTL plus a day are kept.
export function pruneChallengeStore(storeDir, { now = Date.now() } = {}) {
  let removed = 0
  const cutoff = now - MAX_CHALLENGE_TTL_MS - 24 * 60 * 60 * 1000
  for (const sub of ["challenges", "claims"]) {
    const dir = join(storeDir, sub)
    let names
    try {
      names = readdirSync(dir)
    } catch {
      continue
    }
    for (const name of names.slice(0, MAX_STORE_ENTRIES)) {
      try {
        const path = join(dir, name)
        if (!statSync(path).isFile() || statSync(path).mtimeMs > cutoff) continue
        rmSync(path)
        removed++
      } catch {
        // Best-effort cleanup only; unreadable entries are left in place.
      }
    }
  }
  return removed
}

export function verifyTrustedReceipt(opts = {}) {
  const { envelope, keyring, root, challengeStoreDir } = opts
  const now = opts.now ?? Date.now()
  const expected = opts.expected ?? {}
  const failures = []
  const shapeFailures = [...envelopeShapeFailures(envelope)]
  if (shapeFailures.length > 0) return { ok: false, failures: shapeFailures }
  const statementFailures = statementShapeFailures(envelope.statement)
  if (statementFailures.length > 0) return { ok: false, failures: statementFailures }
  const statement = envelope.statement
  try {
    canonicalJson(statement)
  } catch (error) {
    return { ok: false, failures: [`statement is not canonicalizable: ${error.message}`] }
  }
  if (!isPlainObject(keyring)) return { ok: false, failures: ["trusted keyring is missing"] }
  const entry = keyring instanceof Map ? keyring.get(envelope.keyId) : keyring.keys?.[envelope.keyId]
  if (entry === undefined) return { ok: false, failures: [`signing key ${sanitizeQuotedSnippet(envelope.keyId, 60)} is not in the trusted keyring`] }
  failures.push(...keyWindowFailures(entry, now))
  if (entry.revoked !== false || entry.alg !== "Ed25519" || !validPublicJwk(entry.publicKey)) failures.push("trusted keyring entry is invalid")
  // The signing key must be the one the statement claims, and the keyring must bind it to the claimed verifier.
  if (envelope.keyId !== statement.verifier.keyId) failures.push("envelope keyId does not match statement.verifier.keyId")
  if (entry.verifierId !== statement.verifier.id) failures.push("trusted keyring verifierId does not match statement.verifier.id")
  let signatureValid = false
  try {
    const keyObject = createPublicKey({ key: entry.publicKey, format: "jwk" })
    signatureValid = cryptoVerify(null, signingPayload(statement), keyObject, Buffer.from(envelope.signature, "base64url"))
  } catch {
    signatureValid = false
  }
  if (!signatureValid) return { ok: false, failures: [...failures, "Ed25519 signature verification failed"], statement }
  const issued = Date.parse(statement.issuedAt)
  const expires = Date.parse(statement.expiresAt)
  if (issued > now + CLOCK_SKEW_MS) failures.push("statement issuedAt is in the future")
  if (expires <= now) failures.push("statement expired")
  if (!(issued < expires)) failures.push("statement issuedAt must precede expiresAt")
  failures.push(...expectedFailures(statement, expected))
  if (root !== undefined && root !== null) {
    let tree
    try {
      tree = hashWorkspaceTree(root, statement.snapshot.excludePaths)
    } catch (error) {
      failures.push(`cannot re-hash workspace snapshot: ${sanitizeQuotedSnippet(error.message, 120)}`)
    }
    if (tree !== undefined) {
      if (tree.treeHash !== statement.snapshot.treeHash || tree.fileCount !== statement.snapshot.fileCount) failures.push("workspace snapshot does not match the attested tree")
    }
  } else {
    failures.push("no workspace root supplied; snapshot cannot be re-verified")
  }
  // The challenge is spent only when every other check passed, so a failing receipt cannot burn a valid challenge.
  if (failures.length === 0) {
    if (typeof challengeStoreDir === "string" && challengeStoreDir !== "") {
      try {
        consumeChallenge(challengeStoreDir, statement.challenge, { now, digest: createHash("sha256").update(canonicalJson(statement)).digest("hex") })
      } catch (error) {
        failures.push(`challenge rejected: ${error.message}`)
      }
    } else {
      failures.push("no challenge store supplied; single-use replay protection cannot be enforced")
    }
  }
  return { ok: failures.length === 0, failures, statement }
}
