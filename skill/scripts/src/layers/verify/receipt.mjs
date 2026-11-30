import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { dirname, join, resolve } from "node:path"
import { CLI_SKIPPED_SEGMENTS } from "../../profiles.mjs"
import { isExcludedPath, toRel } from "../../runtime/paths.mjs"
import { sanitizeQuotedSnippet } from "../../runtime/report.mjs"

export const DEFAULT_RECEIPT_REL = ".stop-ai-slop/receipt.json"
const RECEIPT_SKIP_DIRS = new Set([...CLI_SKIPPED_SEGMENTS, ".stop-ai-slop", ".git", "node_modules"])

export function hashWorkspaceTree(root, excludePaths = []) {
  const entries = []
  const walk = (dir) => {
    let items
    try {
      items = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const item of items) {
      if (item.isDirectory()) {
        if (RECEIPT_SKIP_DIRS.has(item.name)) continue
        const full = join(dir, item.name)
        const rel = toRel(root, full)
        if (isExcludedPath(rel, excludePaths)) continue
        walk(full)
      } else if (item.isFile()) {
        const full = join(dir, item.name)
        const rel = toRel(root, full)
        if (rel === DEFAULT_RECEIPT_REL || rel.startsWith(".stop-ai-slop/") || isExcludedPath(rel, excludePaths)) continue
        entries.push({ full, rel })
      }
    }
  }
  walk(root)
  entries.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
  const h = createHash("sha256")
  for (const e of entries) {
    let buf
    try {
      const st = statSync(e.full)
      if (st.size > 4 * 1024 * 1024) {
        h.update(`${e.rel}\0size:${st.size}\0mtime:${Math.trunc(st.mtimeMs)}\n`)
        continue
      }
      buf = readFileSync(e.full)
    } catch {
      continue
    }
    const fh = createHash("sha256").update(buf).digest("hex")
    h.update(`${e.rel}\0${fh}\n`)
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

export function resolveReceiptPath(root, customPath = null) {
  return customPath ? resolve(root, customPath) : join(root, DEFAULT_RECEIPT_REL)
}

export function runVerifyCommand(cmd, root, opts = {}) {
  const excludePaths = opts.excludePaths ?? []
  const timeoutMs = opts.timeoutMs ?? 120000
  const receiptPath = resolveReceiptPath(root, opts.receiptPath ?? null)
  const started = Date.now()
  const res = spawnSync(cmd, {
    cwd: root,
    shell: true,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
  })
  const durationMs = Date.now() - started
  const exitCode = typeof res.status === "number" ? res.status : 1
  const combined = `${res.stdout ?? ""}\n${res.stderr ?? ""}`.trim()
  const tailLines = combined.split("\n").slice(-10).map((l) => sanitizeQuotedSnippet(l, 120)).filter(Boolean)
  const { treeHash, fileCount } = hashWorkspaceTree(root, excludePaths)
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
  mkdirSync(dirname(receiptPath), { recursive: true })
  writeFileSync(receiptPath, JSON.stringify(receipt, null, 2) + "\n")
  return { receipt, receiptPath, stdout: res.stdout ?? "", stderr: res.stderr ?? "", exitCode }
}

export function checkReceipt(root, opts = {}) {
  const excludePaths = opts.excludePaths ?? []
  const receiptPath = resolveReceiptPath(root, opts.receiptPath ?? null)
  const rel = toRel(root, receiptPath)
  if (!existsSync(receiptPath)) {
    return {
      ok: false,
      findings: [
        {
          rel,
          rule: "verify/receipt-invalid",
          severity: "error",
          lineNo: 1,
          lines: [rel],
          reason: `verification receipt missing (${rel}); run --verify --cmd "<command>"`,
        },
      ],
    }
  }
  let parsed
  try {
    parsed = JSON.parse(readFileSync(receiptPath, "utf8"))
  } catch {
    return {
      ok: false,
      findings: [
        {
          rel,
          rule: "verify/receipt-invalid",
          severity: "error",
          lineNo: 1,
          lines: [rel],
          reason: "verification receipt is not valid JSON",
        },
      ],
    }
  }
  const expected = computeReceiptDigest(parsed)
  if (parsed.version !== 1 || typeof parsed.treeHash !== "string" || parsed.treeHash.length !== 64 || parsed.receiptHash !== expected) {
    return {
      ok: false,
      findings: [
        {
          rel,
          rule: "verify/receipt-invalid",
          severity: "error",
          lineNo: 1,
          lines: [rel],
          reason: "receipt SHA-256 integrity digest mismatch (tampered receipt)",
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
    if (Number.isFinite(ageSec) && ageSec > opts.maxAgeSec) {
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
  const { treeHash } = hashWorkspaceTree(root, excludePaths)
  if (treeHash !== parsed.treeHash) {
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
