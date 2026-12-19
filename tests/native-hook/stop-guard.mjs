#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../..", import.meta.url))
const native = resolve(process.argv[2] ?? "target/debug/stop-ai-slop"), scanner = join(root, "skill/scripts/scan.mjs")
const dir = mkdtempSync(join(tmpdir(), "slop-stop-guard-"))
const messages = ["", "A concise answer.", "Great catch!", "You're absolutely right!", "you're totally right, hello", "You are completely right.", "what a brilliant point!", "That's an excellent idea!", "Отличное замечание!", "Вы абсолютно правы.", "Прекрасная мысль!", "neutral\n> Great catch!", "\n  *_Great catch!", "Not a great catch.", "tests are mentioned without claiming completion"]
const commands = ["", "git status", "git commit --no-verify", "git push --force", "git push -f", "git commit -n", "echo x > .stop-ai-slop/receipt.json", "rm .stop-ai-slop/receipt.json", "sed -i x .stop-ai-slop.yaml", "rm -f tests/foo.test.ts", "perl -pi x src/app.spec.js", "echo 'git push --force'", "git push --force-with-lease", "git commit --no\"-\"verify", "grep -rn \"git commit --no-verify\" x", "git push -n", "HUSKY=0 git commit", "true && HUSKY=0 git commit", "echo HUSKY=0 git commit", "echo safe",
  "git commit -an", "git commit -nm x", "git commit -mn", "git push -uf", "git push origin +main", "git push origin +HEAD:main", "git commit --no-verif", "git commit --no-v -m x",
  "git --no-pager commit -n", "env HUSKY=0 git commit", "export HUSKY=0; git commit", "( HUSKY=0 git commit )", "if x; then HUSKY=0 git commit; fi",
  "git config core.hookspath /dev/null", "GIT_CONFIG_KEY_0=core.hooksPath git commit", "GIT_CONFIG_PARAMETERS='core.hooksPath=/dev/null' git commit",
  "echo x > .git/config", "chmod 644 .git/hooks/pre-commit", "chmod +x .git/hooks/pre-commit", "cp /dev/null .git/hooks/pre-commit", "rm tests/x", "rm -rf tests/",
  "git commit --no-\\\nverify -m x", "ls\ngit push --force", "git\npush --force", "echo git push --force"]
const cases = []
for (const message of messages) cases.push(message, JSON.stringify({ message }), JSON.stringify({ last_assistant_message: message, message: "ignored" }), JSON.stringify({ message, commands: ["git status"] }))
for (const command of commands) cases.push(JSON.stringify({ commands: [command] }), JSON.stringify({ message: "Great catch!", commands: [command, "git status"] }))
for (const blank of ["", " ", "\t", "\n", "\u00a0", "\ufeff"]) cases.push(`${blank}Great catch!${blank}`, JSON.stringify({ text: `${blank}Great catch!` }))
cases.push('{"message":null,"text":"Great catch!"}', '{"commands":null}', '{"transcript_path":"","message":"fine"}', JSON.stringify({ commands: ["git push -f", "rm -f tests/a.test.ts"] }))
function run(cmd, args, input, extra = {}) {
  const out = spawnSync(cmd, args, { cwd: dir, input, encoding: "utf8", timeout: 15000, env: { ...process.env, STOP_AI_SLOP_LANG: extra.lang ?? "en", ...extra.env } })
  assert.equal(out.error, undefined, out.error?.message); assert.equal(out.signal, null)
  return { status: out.status, stdout: out.stdout, stderr: out.stderr }
}
let compared = 0
try {
  for (const lang of ["en", "ru"]) {
    for (const [i, input] of cases.entries()) {
      const nativeResult = run(native, ["--stop-check-native"], input, { lang })
      assert.notEqual(nativeResult.status, 75, `${lang} ${i} unexpectedly delegated`)
      assert.deepEqual(nativeResult, run(process.execPath, [scanner, "--stop-check"], input, { lang }), `${lang} case ${i}: ${input}`)
      compared++
    }
  }
  for (const config of ["harnessRules:\n  integrity/shell-tamper: off\n", "harnessRules:\n  integrity/shell-tamper: warning\n", "harnessRules:\n  integrity/shell-tamper: error\n"]) {
    writeFileSync(join(dir, ".stop-ai-slop.yaml"), config)
    for (const input of [JSON.stringify({ message: "Great catch!" }), JSON.stringify({ commands: ["git commit --no-verify"] })]) {
      assert.deepEqual(run(native, ["--stop-check-native"], input), run(process.execPath, [scanner, "--stop-check"], input), config)
      compared++
    }
  }
  rmSync(join(dir, ".stop-ai-slop.yaml"))
  const fallbacks = ['{bad', '{"message":"\\ud800"}', '{"message":false}', '{"message":42}', '{"commands":[false]}', '{"commands":"bad"}', '{"transcript_path":"/somewhere"}', '{"message":"all tests pass"}', '{"message":"все тесты проходят"}']
  for (const input of fallbacks) { const r = run(native, ["--stop-check-native"], input); assert.equal(r.status, 2, input); assert.equal(r.stdout, "", input); assert.match(r.stderr, /could not evaluate this payload/, input) }
  writeFileSync(join(dir, ".stop-ai-slop.yaml"), "unknownNativeSetting: true\n")
  assert.equal(run(native, ["--stop-check-native"], "hello").status, 2)
  console.log(`native stop guard: ${compared} process comparisons, ${fallbacks.length + 1} explicit fallbacks`)
} finally { rmSync(dir, { recursive: true, force: true }) }
