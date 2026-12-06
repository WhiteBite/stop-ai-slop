#!/usr/bin/env node
import { spawnSync } from "node:child_process"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

// Narrow exception for the already-coordinated PR. Any source change requires a
// fresh risk review and a deliberate update; it is not a general CI bypass.
export const EXCEPTION = Object.freeze({
  pr: "11",
  base: "main",
  baseOid: "0e85af68637f2b079605697c90f7cc7e12c281ea",
  nodeTree: "036ad9c265ff85e381edcc0d7eecf05206981663",
  nativeTree: "afe86996168f96cdec22350b8530bff3ded6d88c",
  regressionBlob: "81d7c1c5de69e1f7b97e5743543116eac6c563f6",
})
export function matchesException(snapshot) {
  return snapshot.pr === EXCEPTION.pr && snapshot.base === EXCEPTION.base &&
    snapshot.baseOid === EXCEPTION.baseOid && snapshot.nodeTree === EXCEPTION.nodeTree &&
    snapshot.nativeTree === EXCEPTION.nativeTree && snapshot.regressionBlob === EXCEPTION.regressionBlob && snapshot.clean === true
}
function git(...args) {
  const out = spawnSync("git", args, { encoding: "utf8", timeout: 10000, maxBuffer: 4 * 1024 * 1024 })
  if (out.error || out.status !== 0) throw new Error(`git ${args[0]} failed: ${out.error?.message ?? out.stderr.trim()}`)
  return out.stdout.trim()
}
function main() {
  const pr = process.env.COSHIP_PR_NUMBER, base = process.env.COSHIP_BASE_REF
  if (!/^[1-9][0-9]*$/.test(pr ?? "") || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(base ?? "")) throw new Error("missing or invalid PR number/base ref")
  const ref = `origin/${base}`
  let allowed = false
  if (pr === EXCEPTION.pr && base === EXCEPTION.base) {
    const snapshot = {
      pr, base,
      baseOid: git("rev-parse", "--verify", `${ref}^{commit}`),
      nodeTree: git("rev-parse", "--verify", "HEAD:skill/scripts/src"),
      nativeTree: git("rev-parse", "--verify", "HEAD:crates/slop-cli/src"),
      regressionBlob: git("rev-parse", "--verify", "HEAD:tests/baseline/coship-regression.mjs"),
      clean: git("-c", "core.fsmonitor=false", "status", "--porcelain=v1", "--untracked-files=all", "--", "skill/scripts/src", "crates/slop-cli/src", "tests/baseline/coship-regression.mjs") === "",
    }
    allowed = matchesException(snapshot)
    if (!allowed) console.log("coship-gate: PR #11 exception does not match the base or source trees; enforcing normal gate")
  }
  const args = [fileURLToPath(new URL("./check-coship.mjs", import.meta.url)), "--diff", ref]
  if (allowed) args.push("--allow-coship", "PR 11 coordinated changes, pinned base and source trees; added-line baseline regression checked separately")
  const result = spawnSync(process.execPath, args, { stdio: "inherit", timeout: 120000 })
  if (result.error || result.signal || result.status === null) throw new Error(`coship gate failed to run: ${result.error?.message ?? result.signal}`)
  return result.status
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = main() } catch (error) { console.error(`coship-gate: ${error.message}`); process.exitCode = 2 }
}
