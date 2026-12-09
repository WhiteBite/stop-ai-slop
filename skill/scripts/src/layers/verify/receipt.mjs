import { createHash } from "node:crypto"
import { closeSync, constants, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync, opendirSync, readSync, writeFileSync } from "node:fs"
import { runCommand } from "./command-process.mjs"
import { dirname, join, resolve } from "node:path"
import { performance } from "node:perf_hooks"
import { TextDecoder } from "node:util"
import { CLI_SKIPPED_SEGMENTS } from "../../profiles.mjs"
import { isExcludedPath, toRel } from "../../runtime/paths.mjs"
import { sanitizeQuotedSnippet } from "../../runtime/report.mjs"
import { sameFileVersion } from "../../runtime/bounded-read.mjs"
import { validUnicodeStrings } from "../../runtime/unicode-strings.mjs"
import { parseUnambiguousJson } from "../../gate/json.mjs"

export const DEFAULT_RECEIPT_REL = ".stop-ai-slop/receipt.json"
const RECEIPT_SKIP_DIRS = new Set([...CLI_SKIPPED_SEGMENTS, ".stop-ai-slop", ".git", "node_modules"])

const MAX_WORKSPACE_FILE_BYTES = 4 * 1024 * 1024
const MAX_WORKSPACE_TOTAL_BYTES = 256 * 1024 * 1024
const MAX_WORKSPACE_ENTRIES = 10000
const MAX_WORKSPACE_DEPTH = 64

class WorkspaceFileTooLargeError extends Error {
  constructor() { super("workspace file exceeds 4 MiB") }
}

function workspaceFileFingerprint(path, remaining) {
  const before = lstatSync(path, { bigint: true })
  if (!before.isFile()) throw new Error("workspace target is not a regular file")
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  const fd = openSync(path, flags)
  try {
    const opened = fstatSync(fd, { bigint: true })
    if (!sameFileVersion(before, opened)) throw new Error("workspace file changed before reading")
    if (opened.size > BigInt(MAX_WORKSPACE_FILE_BYTES)) throw new WorkspaceFileTooLargeError()
    if (opened.size > BigInt(remaining)) throw new Error("workspace exceeds 256 MiB receipt size limit")
    const bytes = Buffer.allocUnsafe(Number(opened.size) + 1)
    let used = 0
    while (used < bytes.length) {
      const count = readSync(fd, bytes, used, bytes.length - used, null)
      if (count === 0) break
      used += count
    }
    if (used > MAX_WORKSPACE_FILE_BYTES) throw new WorkspaceFileTooLargeError()
    const fingerprint = createHash("sha256").update(bytes.subarray(0, used)).digest("hex")
    const after = fstatSync(fd, { bigint: true })
    const current = lstatSync(path, { bigint: true })
    if (!sameFileVersion(opened, after) || !sameFileVersion(after, current) || BigInt(used) !== after.size) throw new Error("workspace file changed during reading")
    return { fingerprint, size: used }
  } finally {
    closeSync(fd)
  }
}

export function hashWorkspaceTree(root, excludePaths = []) {
  const entries = []
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
  let count = 0
  const walk = (dir, depth) => {
    if (depth > MAX_WORKSPACE_DEPTH) throw new Error("workspace exceeds receipt depth limit (64)")
    let handle
    try { handle = opendirSync(dir, { encoding: "buffer" }) } catch (error) {
      throw new Error(`cannot read receipt workspace directory ${dir}: ${error.message}`)
    }
    try {
      for (let item = handle.readSync(); item !== null; item = handle.readSync()) {
        if (++count > MAX_WORKSPACE_ENTRIES) throw new Error("workspace exceeds receipt entry limit (10000)")
        let name
        try { name = decoder.decode(item.name) } catch {
          throw new Error("non-UTF-8 path in receipt workspace")
        }
        const full = join(dir, name)
        const rel = toRel(root, full)
        if (isExcludedPath(rel, excludePaths)) continue
        if (item.isDirectory()) {
          if (RECEIPT_SKIP_DIRS.has(name)) continue
          walk(full, depth + 1)
        } else if (item.isFile()) {
          if (rel === DEFAULT_RECEIPT_REL || rel.startsWith(".stop-ai-slop/")) continue
          entries.push({ full, rel })
        } else {
          throw new Error(`unsupported receipt workspace entry: ${sanitizeQuotedSnippet(rel, 180)}`)
        }
      }
    } finally { handle.closeSync() }
  }
  walk(root, 0)
  entries.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
  const h = createHash("sha256")
  let total = 0
  for (const e of entries) {
    let fingerprint, size
    try { ({ fingerprint, size } = workspaceFileFingerprint(e.full, MAX_WORKSPACE_TOTAL_BYTES - total)) } catch (error) {
      const name = sanitizeQuotedSnippet(e.rel, 180)
      if (error instanceof WorkspaceFileTooLargeError) throw new Error(`receipt workspace file exceeds 4 MiB: ${name}`)
      throw new Error(`cannot read receipt workspace file ${name}: ${sanitizeQuotedSnippet(error.message, 240)}`)
    }
    total += size
    h.update(`${e.rel}\0${fingerprint}\n`)
  }
  return { treeHash: h.digest("hex"), fileCount: entries.length }
}

export function computeReceiptDigest(payload) {
  const canonical = JSON.stringify({
    version: payload.version,
    cmd: payload.cmd,
    exitCode: payload.exitCode,
    treeHash: payload.treeHash,
    fileCount: payload.fileCount,
    createdAt: payload.createdAt,
    durationMs: payload.durationMs,
    outputTail: payload.outputTail,
  })
  return createHash("sha256").update(`stop-ai-slop-receipt-v1\0${canonical}`).digest("hex")
}

function validReceiptStructure(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false
  const nonNegativeInteger = (n) => Number.isSafeInteger(n) && n >= 0
  if (value.version !== 1 || typeof value.cmd !== "string" || !Number.isSafeInteger(value.exitCode) ||
      typeof value.treeHash !== "string" || !/^[a-f0-9]{64}$/.test(value.treeHash) ||
      !nonNegativeInteger(value.fileCount) || !nonNegativeInteger(value.durationMs) ||
      !Array.isArray(value.outputTail) || !value.outputTail.every((line) => typeof line === "string") ||
      typeof value.createdAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.createdAt)) return false
  const time = Date.parse(value.createdAt)
  return Number.isFinite(time) && new Date(time).toISOString() === value.createdAt
}

export function resolveReceiptPath(root, customPath = null) {
  return resolve(root, customPath || DEFAULT_RECEIPT_REL)
}

const PENDING_RECEIPT = '{"version":0,"status":"verification in progress or interrupted"}\n'

// Static link checks are not race-free; verification commands have the user's permissions.
export function checkReceiptWriteTarget(path) {
  try {
    const info = lstatSync(path)
    if (!info.isFile() || info.nlink !== 1) throw new Error(`receipt target must be a regular single-link file: ${path}`)
  } catch (error) {
    if (error?.code !== "ENOENT") throw error
  }
}

export function writeReceipt(path, text) {
  checkReceiptWriteTarget(path)
  const flags = constants.O_WRONLY | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  const fd = openSync(path, flags, 0o600)
  try {
    const opened = fstatSync(fd)
    if (!opened.isFile() || opened.nlink !== 1) throw new Error(`receipt target must be a regular single-link file: ${path}`)
    ftruncateSync(fd, 0)
    writeFileSync(fd, text)
  } finally {
    closeSync(fd)
  }
}

export async function runVerifyCommand(cmd, root, opts = {}) {
  const excludePaths = opts.excludePaths ?? []
  const timeoutMs = opts.timeoutMs ?? 120000
  if (typeof cmd !== "string" || !cmd.trim() || Buffer.byteLength(cmd, "utf8") > 64 * 1024) throw new Error("slop-gate: --verify requires a nonempty --cmd of at most 64 KiB")
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 1200000) throw new Error("slop-gate: verify timeout must be between 1 and 1200000 ms")
  const receiptPath = resolveReceiptPath(root, opts.receiptPath ?? null)
  const defaultPath = resolveReceiptPath(root)
  if (resolve(dirname(receiptPath)) !== resolve(dirname(defaultPath))) throw new Error("--verify receipt must be a direct file inside .stop-ai-slop")
  const paths = [...new Set([defaultPath, receiptPath])]
  mkdirSync(dirname(defaultPath), { recursive: true })
  if (!lstatSync(dirname(defaultPath)).isDirectory()) throw new Error(".stop-ai-slop must be a real directory")
  for (const path of paths) mkdirSync(dirname(path), { recursive: true })
  for (const path of paths) checkReceiptWriteTarget(path)
  for (const path of paths) writeReceipt(path, PENDING_RECEIPT)
  // Fail before running a command if the workspace cannot be fully fingerprinted.
  hashWorkspaceTree(root, excludePaths)
  const started = performance.now()
  const res = await runCommand(cmd, root, { timeoutMs, maxOutputBytes: 8 * 1024 * 1024, captureOutput: true, label: "--verify" })
  const durationMs = Math.max(0, Math.round(performance.now() - started))
  const exitCode = res.exitCode
  const combined = `${res.stdout ?? ""}\n${res.stderr ?? ""}`.trim()
  const tailLines = combined.split("\n").slice(-10).map((l) => sanitizeQuotedSnippet(l, 120)).filter(Boolean)
  const checkPending = () => checkPendingReceipts(dirname(defaultPath), paths, PENDING_RECEIPT)
  checkPending()
  const { treeHash, fileCount } = hashWorkspaceTree(root, excludePaths)
  checkPending()
  const payload = {
    version: 1,
    cmd: String(cmd),
    exitCode,
    treeHash,
    fileCount,
    createdAt: new Date().toISOString(),
    durationMs,
    outputTail: tailLines,
  }
  const receipt = { ...payload, receiptHash: computeReceiptDigest(payload) }
  writeReceipt(receiptPath, JSON.stringify(receipt, null, 2) + "\n")
  return { receipt, receiptPath, stdout: res.stdout ?? "", stderr: res.stderr ?? "", exitCode }
}

const MAX_RECEIPT_BYTES = 1024 * 1024

export function checkPendingReceipts(dir, paths, pendingText, phase = "verification") {
  if (!lstatSync(dir).isDirectory()) throw new Error(".stop-ai-slop must remain a real directory")
  const expected = Buffer.from(pendingText)
  for (const path of paths) {
    checkReceiptWriteTarget(path)
    if (!readReceiptBytes(path).equals(expected)) throw new Error(`pending receipt changed during ${phase}: ${path}`)
  }
}

export function readReceiptBytes(path) {
  const before = lstatSync(path, { bigint: true })
  if (!before.isFile() || before.size > BigInt(MAX_RECEIPT_BYTES)) throw new Error("receipt must be a regular file no larger than 1 MiB")
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  const fd = openSync(path, flags)
  try {
    const opened = fstatSync(fd, { bigint: true })
    if (!sameFileVersion(before, opened) || opened.size > BigInt(MAX_RECEIPT_BYTES)) throw new Error("receipt changed before reading")
    const bytes = Buffer.allocUnsafe(MAX_RECEIPT_BYTES + 1)
    let used = 0
    while (used < bytes.length) {
      const count = readSync(fd, bytes, used, bytes.length - used, null)
      if (count === 0) break
      used += count
    }
    if (used > MAX_RECEIPT_BYTES) throw new Error("receipt exceeds 1 MiB")
    const after = fstatSync(fd, { bigint: true })
    const current = lstatSync(path, { bigint: true })
    if (!sameFileVersion(opened, after) || !sameFileVersion(after, current) || BigInt(used) !== after.size) throw new Error("receipt changed during reading")
    return bytes.subarray(0, used)
  } finally {
    closeSync(fd)
  }
}

function readReceipt(path) {
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readReceiptBytes(path))
  return parseUnambiguousJson(text)
}

export function checkReceipt(root, opts = {}) {
  const excludePaths = opts.excludePaths ?? []
  const receiptPath = resolveReceiptPath(root, opts.receiptPath ?? null)
  const rel = toRel(root, receiptPath)
  let parsed
  try {
    parsed = readReceipt(receiptPath)
  } catch (error) {
    const missing = error?.code === "ENOENT"
    return {
      ok: false,
      findings: [{
        rel,
        rule: "verify/receipt-invalid",
        severity: "error",
        lineNo: 1,
        lines: [rel],
        reason: missing ? `verification receipt missing (${rel}); run --verify --cmd "<command>"` : "verification receipt is unreadable, invalid JSON or not a regular file within 1 MiB",
      }],
    }
  }
  if (!validReceiptStructure(parsed) || !validUnicodeStrings(parsed)) {
    return {
      ok: false,
      findings: [{ rel, rule: "verify/receipt-invalid", severity: "error", lineNo: 1, lines: [rel], reason: "invalid receipt structure" }],
    }
  }
  const expected = computeReceiptDigest(parsed)
  if (parsed.receiptHash !== expected) {
    return {
      ok: false,
      findings: [
        {
          rel,
          rule: "verify/receipt-invalid",
          severity: "error",
          lineNo: 1,
          lines: [rel],
          reason: "receipt SHA-256 integrity digest mismatch",
        },
      ],
    }
  }
  const findings = []
  if (parsed.exitCode !== 0) {
    findings.push({
      rel,
      rule: "verify/receipt-invalid",
      severity: "error",
      lineNo: 1,
      lines: [parsed.cmd ?? ""],
      reason: `verified command failed with exitCode=${parsed.exitCode} (${sanitizeQuotedSnippet(parsed.cmd, 60)})`,
    })
  }
  if (typeof opts.maxAgeSec === "number" && opts.maxAgeSec > 0 && parsed.createdAt) {
    const ageSec = (Date.now() - Date.parse(parsed.createdAt)) / 1000
    if (ageSec < 0) {
      findings.push({
        rel,
        rule: "verify/receipt-invalid",
        severity: "error",
        lineNo: 1,
        lines: [parsed.createdAt],
        reason: "receipt timestamp is in the future",
      })
    } else if (ageSec > opts.maxAgeSec) {
      findings.push({
        rel,
        rule: "verify/receipt-invalid",
        severity: "error",
        lineNo: 1,
        lines: [parsed.createdAt],
        reason: `receipt expired (${Math.round(ageSec)}s > ${opts.maxAgeSec}s)`,
      })
    }
  }
  let tree
  try {
    tree = hashWorkspaceTree(root, excludePaths)
  } catch (error) {
    findings.push({ rel, rule: "verify/receipt-invalid", severity: "error", lineNo: 1, lines: [rel], reason: `cannot check workspace tree: ${sanitizeQuotedSnippet(error.message, 120)}` })
    return { ok: false, receipt: parsed, findings }
  }
  if (tree.treeHash !== parsed.treeHash || tree.fileCount !== parsed.fileCount) {
    findings.push({
      rel,
      rule: "verify/receipt-invalid",
      severity: "error",
      lineNo: 1,
      lines: [parsed.treeHash ?? ""],
      reason: "workspace files changed after receipt was recorded (stale receipt)",
    })
  }
  return { ok: findings.length === 0, receipt: parsed, findings }
}
