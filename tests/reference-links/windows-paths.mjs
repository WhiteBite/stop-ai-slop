#!/usr/bin/env node
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

export function windowsPathErrors(paths) {
  const errors = [], seen = new Map()
  for (const path of paths) {
    const parts = path.split("/")
    if (parts.some((part) => !part || part === "." || part === ".." || /[<>:"\\|?*\x00-\x1f]/.test(part) || /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\..*)?$/i.test(part))) {
      errors.push(`Windows-incompatible path: ${JSON.stringify(path)}`)
    }
    for (let i = 1; i <= parts.length; i++) {
      const prefix = parts.slice(0, i).join("/"), folded = prefix.toLowerCase(), previous = seen.get(folded)
      if (previous !== undefined && previous !== prefix) errors.push(`case collision: ${JSON.stringify(previous)} and ${JSON.stringify(prefix)}`)
      else seen.set(folded, prefix)
    }
  }
  return errors
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const path of ["tests/aux/x.mjs", "NUL.txt", "foo/COM1.x", "lpt²", "bad./x", "bad /x", "a:b", "x\\y", "x?y"]) assert.notEqual(windowsPathErrors([path]).length, 0, path)
  assert.notEqual(windowsPathErrors(["src/A/file", "src/a/other"]).length, 0)
  assert.deepEqual(windowsPathErrors(["tests/aux-files/x.mjs", "src/a.mjs", "src/b.mjs"]), [])
  const root = fileURLToPath(new URL("../../", import.meta.url))
  const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root }).toString("utf8").split("\0").filter(Boolean)
  const errors = windowsPathErrors([...new Set(files)])
  if (errors.length) { for (const error of errors) console.error(error); process.exitCode = 1 }
  else console.log(`Windows paths: ${new Set(files).size} non-ignored files checked`)
}
