import { writeFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { join, resolve } from "node:path"
import { toRel } from "../../runtime/paths.mjs"
import { collectFiles } from "../../runtime/git.mjs"
import { assertMatchesIndex } from "./mutation-diff.mjs"
import { isMutationSource } from "./mutation-policy.mjs"
import { runCommand } from "./command-process.mjs"
import { assertMutationPath, createMutationWorkspace, readMutationFile } from "./mutation-workspace.mjs"

export const MUTATION_OPS = [
  { name: "strict-eq", re: /===/, replace: "!==" },
  { name: "strict-neq", re: /!==/, replace: "===" },
  { name: "gte", re: />=/, replace: ">" },
  { name: "lte", re: /<=/, replace: "<" },
  { name: "and-to-or", re: /&&/, replace: "||" },
  { name: "or-to-and", re: /\|\|/, replace: "&&" },
  { name: "return-true", re: /\breturn\s+true\b/, replace: "return false" },
  { name: "return-false", re: /\breturn\s+false\b/, replace: "return true" },
  { name: "py-return-true", re: /\breturn\s+True\b/, replace: "return False" },
  { name: "py-return-false", re: /\breturn\s+False\b/, replace: "return True" },
  { name: "py-eq", re: /(?<![=!<>])==(?!=)/, replace: "!=" },
  { name: "py-neq", re: /!=(?!=)/, replace: "==" },
]

function isSkippableCodeLine(line) {
  const t = line.trim()
  if (t === "" || t.startsWith("//") || t.startsWith("/*") || t.startsWith("*") || t.startsWith("#")) return true
  if (/^(?:import|export\s+\{|from\s+\S+\s+import)\b/.test(t)) return true
  return false
}

// Length-preserving blanking of string/comment contents; template literals and block comments carry state across lines.
export function blankStringsAndComments(lines, isPy) {
  const out = []
  let inBlockComment = false
  let templateEnd = null
  let exprDepth = 0
  for (const line of lines) {
    const masked = line.split("")
    let k = 0
    while (k < line.length) {
      if (inBlockComment) {
        if (line[k] === "*" && line[k + 1] === "/") {
          masked[k] = " "
          masked[k + 1] = " "
          k += 2
          inBlockComment = false
        } else {
          masked[k] = " "
          k++
        }
        continue
      }
      if (templateEnd !== null && exprDepth === 0) {
        if (line[k] === "\\") {
          masked[k] = " "
          if (k + 1 < line.length) masked[k + 1] = " "
          k += 2
          continue
        }
        if (templateEnd === "`" && line[k] === "$" && line[k + 1] === "{") {
          masked[k] = " "
          k += 2
          exprDepth = 1
          continue
        }
        if (line.startsWith(templateEnd, k)) {
          for (let t = 0; t < templateEnd.length; t++) masked[k + t] = " "
          k += templateEnd.length
          templateEnd = null
          continue
        }
        if (line[k] !== "\n") masked[k] = " "
        k++
        continue
      }
      const ch = line[k]
      if (!isPy && ch === "/" && line[k + 1] === "/") {
        for (; k < line.length; k++) masked[k] = " "
        break
      }
      if (isPy && ch === "#") {
        for (; k < line.length; k++) masked[k] = " "
        break
      }
      if (!isPy && ch === "/" && line[k + 1] === "*") {
        masked[k] = " "
        masked[k + 1] = " "
        k += 2
        inBlockComment = true
        continue
      }
      if (exprDepth > 0) {
        if (ch === "{") exprDepth++
        else if (ch === "}") {
          exprDepth--
          k++
          continue
        }
      }
      if (ch === '"' || ch === "'") {
        const quote = ch
        k++
        while (k < line.length) {
          if (line[k] === "\\") {
            masked[k] = " "
            if (k + 1 < line.length) masked[k + 1] = " "
            k += 2
            continue
          }
          if (line[k] === quote) {
            k++
            break
          }
          masked[k] = " "
          k++
        }
        continue
      }
      if (isPy && (line.startsWith('"""', k) || line.startsWith("'''", k))) {
        templateEnd = line.slice(k, k + 3)
        for (let t = 0; t < 3; t++) masked[k + t] = " "
        k += 3
        continue
      }
      if (!isPy && ch === "`") {
        templateEnd = "`"
        k++
        continue
      }
      k++
    }
    out.push(masked.join(""))
  }
  return out
}

export function generateLineMutants(rel, text, targetLines = null, maxCandidates = Infinity) {
  const lines = text.replaceAll("\r\n", "\n").split("\n")
  const isPy = /\.py$/i.test(rel)
  const maskedLines = blankStringsAndComments(lines, isPy)
  const mutants = []
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1
    if (targetLines !== null && !targetLines.has(lineNo)) continue
    const line = lines[i] ?? ""
    if (isSkippableCodeLine(line)) continue
    const masked = maskedLines[i] ?? ""
    for (const op of MUTATION_OPS) {
      if (op.name.startsWith("py-") && !isPy) continue
      if (!op.name.startsWith("py-") && isPy && (op.name === "strict-eq" || op.name === "strict-neq" || op.name === "and-to-or" || op.name === "or-to-and")) continue
      const m = op.re.exec(masked)
      if (m === null) continue
      const mutated = line.slice(0, m.index) + op.replace + line.slice(m.index + m[0].length)
      if (mutated === line) continue
      mutants.push({ rel, lineNo, op: op.name, before: line.trim(), after: mutated.trim(), idx: i, mutatedLine: mutated })
      if (mutants.length >= maxCandidates) return mutants
    }
  }
  return mutants
}

export async function runMutationTest(paths, root, opts = {}) {
  const testCmd = opts.testCmd
  if (typeof testCmd !== "string" || !testCmd.trim() || Buffer.byteLength(testCmd, "utf8") > 64 * 1024) throw new Error("slop-gate: --mutate requires a nonempty --test-cmd of at most 64 KiB")
  const maxMutants = opts.maxMutants ?? 25
  const timeoutMs = opts.timeoutMs ?? 30000
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 1200000) throw new Error("slop-gate: mutation timeout must be between 1 and 1200000 ms")
  if (!Number.isInteger(maxMutants) || maxMutants < 1 || maxMutants > 1000) throw new Error("slop-gate: --max-mutants must be between 1 and 1000")
  const excludePaths = opts.excludePaths ?? []

  const perFile = new Map()
  let candidatesTotal = 0
  const COLLECT_CAP = 10000
  const sourceHashes = new Map()
  const scoped = opts.selection !== null && opts.selection !== undefined
  const scopedLines = scoped ? [...opts.selection.values()].reduce((sum, added) => sum + added.length, 0) : null
  function addCandidates(rel, abs, added) {
    assertMutationPath(root, abs)
    const { bytes } = readMutationFile(abs)
    let text
    try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) } catch { throw new Error(`${rel}: non-UTF-8 mutation source`) }
    const normalized = text.replaceAll("\r\n", "\n")
    if (normalized.includes("\r") || (text.includes("\r\n") && (normalized.match(/\n/g) ?? []).length !== (text.match(/\r\n/g) ?? []).length)) {
      throw new Error(`${rel}: mixed line endings unsupported`)
    }
    if (opts.staged) assertMatchesIndex(root, rel, bytes)
    if (added !== null) {
      const lines = normalized.split("\n")
      for (const item of added) {
        if (!Number.isSafeInteger(item.lineNo) || item.lineNo < 1 || lines[item.lineNo - 1] !== item.text) throw new Error(`${rel}: working file differs from mutation diff`)
      }
    }
    sourceHashes.set(rel, createHash("sha256").update(bytes).digest("hex"))
    const found = generateLineMutants(rel, text, added === null ? null : new Set(added.map((item) => item.lineNo)), COLLECT_CAP - candidatesTotal)
    perFile.set(rel, found)
    candidatesTotal += found.length
  }
  if (scoped) {
    for (const [rel, added] of opts.selection) {
      if (candidatesTotal >= COLLECT_CAP) break
      const abs = resolve(root, rel)
      addCandidates(rel, abs, added)
    }
  } else {
    for (const path of paths) assertMutationPath(root, path, true)
    const files = collectFiles(paths, root, excludePaths)
    for (const abs of files) {
      if (candidatesTotal >= COLLECT_CAP) break
      const rel = toRel(root, abs)
      if (!isMutationSource(rel)) continue
      addCandidates(rel, abs, null)
    }
  }

  // Round-robin across sorted files keeps the mutant mix representative instead of draining the first file.
  const queues = [...perFile.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([, found]) => [...found])
  const selected = []
  while (selected.length < maxMutants) {
    let progress = false
    for (const queue of queues) {
      if (selected.length >= maxMutants) break
      if (queue.length === 0) continue
      selected.push(queue.shift())
      progress = true
    }
    if (!progress) break
  }
  const truncated = candidatesTotal > selected.length
  if (selected.length === 0) {
    if (scoped) return { total: 0, killed: 0, survived: 0, score: 0, findings: [], noop: true, truncated: false, scopedLines, candidatesTotal: 0 }
    throw new Error("slop-gate: --mutate has no mutation candidates; test effectiveness not measured")
  }

  const workspace = createMutationWorkspace(root)
  try {
    for (const rel of new Set(selected.map((m) => m.rel))) {
      const target = join(workspace.seed, rel)
      assertMutationPath(workspace.seed, target)
      const digest = createHash("sha256").update(readMutationFile(target).bytes).digest("hex")
      if (digest !== sourceHashes.get(rel)) throw new Error(`${rel}: mutation source changed while preparing workspace`)
    }
    const baseline = workspace.copy("baseline")
    let baselineExit
    try {
      baselineExit = (await runCommand(testCmd, baseline, { timeoutMs, maxOutputBytes: 4 * 1024 * 1024, captureOutput: false, label: "--mutate test" })).exitCode
    } catch (error) {
      throw new Error(`mutation baseline: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (baselineExit !== 0) {
      throw new Error(`slop-gate: --mutate baseline test command failed (exit ${baselineExit}) before any mutation`)
    }
    workspace.remove(baseline)
    let killed = 0
    const findings = []
    for (const [index, m] of selected.entries()) {
      const workDir = workspace.copy(`run-${index}`)
      const targetAbs = join(workDir, m.rel)
      assertMutationPath(workDir, targetAbs)
      const original = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readMutationFile(targetAbs).bytes)
      const eol = original.includes("\r\n") ? "\r\n" : "\n"
      const lines = original.replaceAll("\r\n", "\n").split("\n")
      if (lines[m.idx]?.trim() !== m.before) throw new Error(`${m.rel}: mutation source changed before execution`)
      lines[m.idx] = m.mutatedLine
      writeFileSync(targetAbs, lines.join(eol))
      let code
      try {
        code = (await runCommand(testCmd, workDir, { timeoutMs, maxOutputBytes: 4 * 1024 * 1024, captureOutput: false, label: "--mutate test" })).exitCode
      } catch (error) {
        throw new Error(`${m.rel}:${m.lineNo} ${m.op}: ${error instanceof Error ? error.message : String(error)}`)
      }
      workspace.remove(workDir)
      // POSIX shells can translate a child signal into 128+signal; explicit exits are indistinguishable.
      if (code === 126 || code === 127 || (process.platform !== "win32" && code >= 128 && code <= 255)) {
        throw new Error(`${m.rel}:${m.lineNo} ${m.op}: test command returned ambiguous shell exit ${code}; mutation result not measured`)
      }
      if (code !== 0) {
        killed++
      } else {
        findings.push({
          rel: m.rel,
          rule: "verify/mutant-survived",
          severity: "warning",
          lineNo: m.lineNo,
          lines: [m.before],
          reason: `mutant survived (${m.op}): "${m.before.slice(0, 45)}" -> "${m.after.slice(0, 45)}"`,
        })
      }
    }
    const total = selected.length
    const survived = total - killed
    const score = Math.round((killed / total) * 100)
    return { total, killed, survived, score, findings, noop: false, truncated, scopedLines, candidatesTotal }
  } finally {
    workspace.dispose()
  }
}
