import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, sep } from "node:path"

const git = (cwd, args) => spawnSync("git", ["-c", "user.email=slop@test", "-c", "user.name=slop", ...args], { cwd, stdio: "pipe" })

function initRepo(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  git(dir, ["init", "-q", "-b", "main"])
  return dir
}

function run(selfPath, args, cwd) {
  const res = spawnSync(process.execPath, [selfPath, ...args], { cwd, encoding: "utf8", env: { ...process.env, STOP_AI_SLOP_LANG: "en" } })
  return { status: res.status ?? 1, out: `${res.stdout ?? ""}${res.stderr ?? ""}` }
}

export default async function ({ check, selfPath }) {
  const bare = initRepo("slop-gate-portable-bare-")
  try {
    const res = run(selfPath, ["--install"], bare)
    check(
      "install-portable: without a package marker install fails closed and writes no hooks",
      res.status === 2 && res.out.includes("portable scanner command unavailable") && !existsSync(join(bare, ".git", "hooks", "pre-commit")),
      `exit ${res.status}: ${res.out.slice(0, 400)}`,
    )
    const local = run(selfPath, ["--install", "--allow-local-paths"], bare)
    const hook = existsSync(join(bare, ".git", "hooks", "pre-commit")) ? readFileSync(join(bare, ".git", "hooks", "pre-commit"), "utf8") : ""
    check(
      "install-portable: --allow-local-paths uses the legacy absolute node command",
      local.status === 0 && hook.includes(`node "${selfPath.split(sep).join("/")}" --staged`),
      `exit ${local.status}: ${hook.slice(0, 300)}`,
    )
  } finally {
    rmSync(bare, { recursive: true, force: true })
  }

  const npm = initRepo("slop-gate-portable-npm-")
  try {
    writeFileSync(join(npm, "package.json"), '{\n  "name": "fixture",\n  "scripts": {}\n}\n')
    const res = run(selfPath, ["--install"], npm)
    const hook = readFileSync(join(npm, ".git", "hooks", "pre-commit"), "utf8")
    const pkg = readFileSync(join(npm, "package.json"), "utf8")
    check(
      "install-portable: npm project gets npx commands in hooks and bare package scripts",
      res.status === 0 && hook.includes("npx --no-install stop-ai-slop --staged") && pkg.includes('"stop-ai-slop": "stop-ai-slop --staged"') && pkg.includes('"stop-ai-slop:all": "stop-ai-slop scan"'),
      `exit ${res.status}: ${hook.slice(0, 240)} ${pkg}`,
    )
  } finally {
    rmSync(npm, { recursive: true, force: true })
  }

  const tracked = initRepo("slop-gate-portable-tracked-")
  try {
    mkdirSync(join(tracked, "skill", "scripts"), { recursive: true })
    writeFileSync(join(tracked, "skill", "scripts", "scan.mjs"), "// fixture scanner\n")
    mkdirSync(join(tracked, "subdir"), { recursive: true })
    git(tracked, ["add", "skill/scripts/scan.mjs"])
    const res = run(selfPath, ["--install"], join(tracked, "subdir"))
    const hookPath = join(tracked, ".git", "hooks", "pre-commit")
    const hook = existsSync(hookPath) ? readFileSync(hookPath, "utf8") : ""
    check(
      "install-portable: install from a subdirectory targets the repo root and prefers a tracked scanner",
      res.status === 0 && hook.includes("node ./skill/scripts/scan.mjs --staged") && !existsSync(join(tracked, "subdir", ".git")),
      `exit ${res.status}: ${hook.slice(0, 300)}`,
    )
  } finally {
    rmSync(tracked, { recursive: true, force: true })
  }
}
