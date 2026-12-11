import { execFileSync } from "node:child_process"
import { join } from "node:path"

export default async function ({ check, selfRoot }) {
  try {
    execFileSync(process.execPath, [join(selfRoot, "tests/prose-fix/test.mjs")], { cwd: selfRoot, stdio: "pipe" })
    check("prose-fix: subtraction fixtures, rescan verification, CLI apply and idempotence", true)
  } catch (error) {
    check("prose-fix: subtraction fixtures, rescan verification, CLI apply and idempotence", false, `${error.stdout ?? ""}${error.stderr ?? ""}`)
  }
}
