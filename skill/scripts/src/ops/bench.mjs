import { execFileSync } from "node:child_process"
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { assertNoSymlinkComponents } from "../../vendor/harness-kit/src/atomic.mjs"
import { readAuxText, writeAuxText } from "./file-state/aux-text.mjs"
import { parseUnambiguousJson } from "../gate/json.mjs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { collectFiles, gitToplevel, scanFiles } from "../runtime/git.mjs"
import { loadGitattributesGenerated } from "../generated.mjs"
import { T } from "../runtime/i18n.mjs"

export const BENCH_COHORT = [
  { repo: "expressjs/express", sha: "43020ff2753477a5abc75a72931a807503d31bbf" },
  { repo: "pallets/flask", sha: "6b054f8f3876ff4c31580b014d344c4cf491059d" },
  { repo: "gin-gonic/gin", sha: "3f818c3fa69e03feb46d2b49d2a8084c425cbed6" },
  { repo: "tokio-rs/tokio", sha: "b3ff911c389405a5fc2fb931517449c26b252d56" },
  { repo: "rack/rack", sha: "e9f2f246377da9d1c1cb55dae4328273ef235488" },
  { repo: "redis/redis", sha: "dc57ee03b1c5b8f646718e362f3a809a7511ad36" },
  { repo: "PowerShell/PowerShell", sha: "c066cd85aa5c0dec8bb4a7007f86431693bf0542" },
  { repo: "vuejs/vue", sha: "9e88707940088cb1f4cd7dd210c9168a50dc347c" },
]
const activeBenchRepos = new Map()

function isolatedGitEnv() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("GIT_")))
  env.GIT_CONFIG_NOSYSTEM = "1"
  env.GIT_CONFIG_GLOBAL = process.platform === "win32" ? "NUL" : "/dev/null"
  env.GIT_TERMINAL_PROMPT = "0"
  return env
}

function assertBenchRepo(dir) {
  const original = activeBenchRepos.get(dir)
  if (!original) throw new Error("bench directory is not owned by this run")
  assertNoSymlinkComponents(dir)
  const current = lstatSync(dir, { bigint: true })
  if (!current.isDirectory() || current.dev !== original.dev || current.ino !== original.ino) throw new Error("bench directory changed")
}

export function disposeBenchRepo(dir) {
  assertBenchRepo(dir)
  rmSync(dir, { recursive: true })
  activeBenchRepos.delete(dir)
}

export function benchEnsureRepo(repo, sha) {
  let dir = null
  try {
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*\/[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(repo) || repo.includes("..") || !/^[0-9a-f]{40}$/.test(sha)) throw new Error("invalid benchmark repository or revision")
    const tempRoot = realpathSync(tmpdir())
    assertNoSymlinkComponents(tempRoot)
    dir = mkdtempSync(join(tempRoot, "stop-ai-slop-bench-"))
    const info = lstatSync(dir, { bigint: true })
    activeBenchRepos.set(dir, info)
    const hooks = join(dir, ".slop-empty-hooks")
    mkdirSync(hooks, { mode: 0o700 })
    const env = isolatedGitEnv()
    const git = (args) => {
      assertBenchRepo(dir)
      const result = execFileSync("git", ["-c", `core.hooksPath=${hooks}`, "-c", "core.fsmonitor=false", "-c", "protocol.file.allow=never", ...args], { cwd: dir, env, encoding: "utf8", timeout: 120000, killSignal: "SIGKILL", maxBuffer: 32 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] })
      assertBenchRepo(dir)
      return result
    }
    git(["init", "-q", "--template="])
    console.log(T("benchFetch", repo, sha.slice(0, 12)))
    git(["fetch", "-q", "--depth", "1", `https://github.com/${repo}`, sha])
    git(["checkout", "-q", "--detach", "FETCH_HEAD"])
    if (git(["rev-parse", "HEAD"]).trim() !== sha) throw new Error("benchmark checkout revision mismatch")
    return dir
  } catch (error) {
    if (dir !== null && activeBenchRepos.has(dir)) {
      try { disposeBenchRepo(dir) } catch (cleanup) { console.error(`slop-gate: bench cleanup refused: ${cleanup.message}`) }
    }
    const detail = String(error?.stderr ?? error?.message ?? error).trim().split("\n")[0]
    console.error(`slop-gate: bench: не удалось получить ${repo}@${String(sha).slice(0, 12)}: ${detail}`)
    return null
  }
}
export function benchScanRepo(dir) {
  assertBenchRepo(dir)
  const files = collectFiles(["."], dir, [], { gitEnv: isolatedGitEnv() })
  const findings = scanFiles(files, dir, null, { gitattr: loadGitattributesGenerated(dir), cfgPaths: [], scanGenerated: false })
  const counts = {}
  for (const f of findings) counts[f.rule] = (counts[f.rule] ?? 0) + 1
  assertBenchRepo(dir)
  return counts
}
export function benchDelta(history, current) {
  const out = []
  for (const [repo, rules] of Object.entries(current)) {
    const was = history[repo] ?? {}
    for (const [rule, now] of Object.entries(rules)) {
      const prev = was[rule] ?? 0
      if (now > prev) out.push({ repo, rule, was: prev, now })
    }
  }
  return out.sort((a, b) => (a.repo === b.repo ? (a.rule < b.rule ? -1 : 1) : a.repo < b.repo ? -1 : 1))
}
export function benchSorted(perRepo) {
  const out = {}
  for (const repo of Object.keys(perRepo).sort()) {
    const rules = {}
    for (const rule of Object.keys(perRepo[repo]).sort()) rules[rule] = perRepo[repo][rule]
    out[repo] = rules
  }
  return out
}
export function readBenchHistory(path) {
  const input = readAuxText(path, "bench history")
  if (input === null) return { input, history: {} }
  const history = parseUnambiguousJson(input.text)
  const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v)
  if (!object(history) || Object.values(history).some((rules) => !object(rules) || Object.values(rules).some((n) => !Number.isSafeInteger(n) || n < 0))) throw new Error("invalid bench history")
  return { input, history }
}

export function saveBenchHistory(path, input, history) {
  writeAuxText(path, input, JSON.stringify(history, null, 2) + "\n", "bench history", 0o666)
}

export function cmdBench(write) {
  const historyPath = join(gitToplevel(process.cwd()), "bench-history.json")
  const { input, history } = readBenchHistory(historyPath)
  const perRepo = {}
  for (const { repo, sha } of BENCH_COHORT) {
    const dir = benchEnsureRepo(repo, sha)
    if (dir === null) return 2
    try { perRepo[repo] = benchScanRepo(dir) }
    finally { disposeBenchRepo(dir) }
  }
  const sorted = benchSorted(perRepo)
  for (const [repo, rules] of Object.entries(sorted)) {
    const total = Object.values(rules).reduce((a, b) => a + b, 0)
    console.log(`${repo}: ${total}`)
    for (const [rule, n] of Object.entries(rules)) console.log(`  ${rule} ${n}`)
  }
  if (write) {
    saveBenchHistory(historyPath, input, sorted)
    console.log(T("benchWritten", BENCH_COHORT.length))
    return 0
  }
  if (input === null) console.log("slop-gate: bench: история пуста — запишите эталон через --bench-write")
  const delta = benchDelta(history, perRepo)
  if (delta.length === 0) {
    console.log(T("benchNoGrowth"))
    return 0
  }
  console.log(T("benchGrowthHeader"))
  for (const d of delta) console.log(T("benchDeltaLine", d.repo, d.rule, d.was, d.now))
  return 1
}
