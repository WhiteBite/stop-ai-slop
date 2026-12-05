import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync } from "node:fs"
import { join } from "node:path"

export function isolateGitEnvironment() {
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("GIT_")) delete process.env[key]
  }
  process.env.GIT_CONFIG_NOSYSTEM = "1"
  process.env.GIT_CONFIG_GLOBAL = process.platform === "win32" ? "NUL" : "/dev/null"
  process.env.GIT_TERMINAL_PROMPT = "0"
}

export function initGit(root) {
  mkdirSync(root, { recursive: true })
  const result = spawnSync("git", ["-c", "init.templateDir=", "init", "-q", root], { encoding: "utf8", timeout: 30000 })
  assert.equal(result.error, undefined, result.error?.message)
  assert.equal(result.status, 0, result.stderr)
  mkdirSync(join(root, ".git", "hooks"), { recursive: true })
}
