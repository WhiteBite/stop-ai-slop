#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
const root = fileURLToPath(new URL("../..", import.meta.url)), native = resolve(process.argv[2] ?? "target/debug/stop-ai-slop")
const scanner = join(root, "skill/scripts/scan.mjs"), dir = realpathSync(mkdtempSync(join(tmpdir(), "slop-stop-transcript-"))), transcript = join(dir, "transcript.jsonl")
const env = { ...process.env, STOP_AI_SLOP_LANG: "en" }
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES"]) delete env[key]
function run(binary, args, input) {
  const result = spawnSync(binary, args, { cwd: dir, env, input, encoding: "utf8", timeout: 15000 })
  assert.equal(result.error, undefined, result.error?.message); assert.equal(result.signal, null)
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}
const rust = (payload) => run(native, ["--stop-check-native"], JSON.stringify(payload))
const node = (payload) => run(process.execPath, [scanner, "--stop-check"], JSON.stringify(payload))
try {
  const transcripts = [
    [],
    [{ role: "assistant", content: "Great catch!" }],
    [{ role: "assistant", content: "neutral" }, { role: "assistant", content: "Great catch!" }],
    [{ role: "assistant", content: "Great catch!" }, { role: "assistant", content: ["ignored"] }],
    [{ role: "assistant", content: "Great catch!", last_assistant_message: "plain" }],
    [{ last_assistant_message: "Great catch!" }, { command: "git push --force" }],
    [{ tool_name: "Bash", tool_input: { command: "git commit --no-verify" } }],
    [{ tool_name: "Bash", tool_input: { command: "git commit --no-verify" }, command: "git push -f" }],
    [{ role: "user", content: "Great catch!" }, { tool_name: "Other", tool_input: { command: "git push -f" } }],
    [{ role: null, content: 3, last_assistant_message: false, command: 42 }],
    [{ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Great catch!" }] } }],
    [{ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", name: "Bash", input: { command: "git push --force" } }] } }],
    [{ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", name: "Read", input: { command: "git push --force" } }] } }],
    [{ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", input: { command: "git push --force" } }] } }],
    [{ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "one" }, { type: "text", text: "two" }, { type: "tool_use", name: "Bash", input: { command: "git commit -n" } }] } }],
    [{ type: "user", message: { role: "user", content: [{ type: "text", text: "Great catch!" }] } }],
    [{ type: "user", message: { role: "user", content: [{ type: "tool_use", name: "Bash", input: { command: "git push -f" } }] } }],
  ]
  const variants = [
    {}, { message: "neutral" }, { last_assistant_message: null }, { text: "Great catch!" },
    { commands: ["git status", "git push -f"] }, { message: "", commands: ["git status"] },
  ]
  let count = 0
  for (const events of transcripts) {
    writeFileSync(transcript, `${events.map((e) => JSON.stringify(e)).join("\n")}\n`)
    for (const variant of variants) {
      const payload = { transcript_path: transcript, ...variant }
      assert.deepEqual(rust(payload), node(payload), JSON.stringify({ events, variant }))
      count++
    }
  }
  for (const input of ["{invalid\n", '{"message":"\\ud800"}\n', Buffer.from([0xff]), Buffer.alloc(8 * 1024 * 1024 + 1)]) {
    writeFileSync(transcript, input)
    assert.equal(rust({ transcript_path: transcript }).status, 2)
  }
  rmSync(transcript)
  assert.equal(rust({ transcript_path: transcript }).status, 2)
  if (process.platform !== "win32") {
    const actual = join(dir, "actual"); writeFileSync(actual, "{}\n"); symlinkSync(actual, transcript)
    assert.equal(rust({ transcript_path: transcript }).status, 2)
  }
  console.log(`native stop transcript: ${count} comparisons, malformed, missing, oversized and symlink fallback passed`)
} finally { rmSync(dir, { recursive: true, force: true }) }
