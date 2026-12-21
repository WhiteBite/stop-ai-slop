#!/usr/bin/env node
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { readRequiredUtf8Text } from "./src/ops/file-state/text-snapshot.mjs"

const scanner = fileURLToPath(new URL("./scan.mjs", import.meta.url))
const [base, format, strict, annotations, eventPath] = process.argv.slice(2)
if (!base || !["text", "json", "sarif", "agent"].includes(format) || !eventPath) {
  console.error("pr-triage: expected base ref, report format, strict, annotations and GitHub event path")
  process.exit(2)
}
let body
try {
  const event = JSON.parse(readRequiredUtf8Text(eventPath, "PR event"))
  if (!event.pull_request || (event.pull_request.body !== null && typeof event.pull_request.body !== "string")) {
    throw new Error("event must contain a pull_request body")
  }
  body = event.pull_request.body ?? ""
} catch (error) {
  console.error(`pr-triage: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(2)
}
const shared = ["--format", format]
if (strict === "true") shared.push("--strict")
if (annotations === "true" && format === "text") shared.push("--annotations")
// triage and scanner always ship from the same tree, so --policy-ref support is version-consistent
const runs = [
  { name: "code harness", args: ["--harness", "--diff", base, "--policy-ref", base, ...shared], input: "" },
  { name: "changed UI", args: ["--ui", "--diff", base, "--policy-ref", base, ...shared], input: "" },
  { name: "changed prose", args: ["--prose", "--diff", base, "--policy-ref", base, ...shared], input: "" },
  { name: "PR description", args: ["--prose", "--pr-body", "--diff", base, "--policy-ref", base, ...shared], input: body },
]
let status = 0
for (const { name, args, input } of runs) {
  if (format === "text") console.log(`pr-triage: ${name}`)
  const result = spawnSync(process.execPath, [scanner, ...args], { cwd: process.cwd(), input, encoding: "utf8", timeout: 120000, killSignal: "SIGKILL", maxBuffer: 64 * 1024 * 1024 })
  if (result.stdout) process.stdout.write(result.stdout)
  if (result.stderr) process.stderr.write(result.stderr)
  if (result.error) console.error(`pr-triage: ${name}: ${result.error.message}`)
  if (result.error || result.status === null || result.status > 1) status = 2
  else if (result.status === 1 && status === 0) status = 1
}
process.exitCode = status
