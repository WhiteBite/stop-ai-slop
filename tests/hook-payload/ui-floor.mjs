#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { evaluateEdit } from "../../skill/scripts/src/gate/gate.mjs"

const root = fileURLToPath(new URL("../..", import.meta.url))
const cli = join(root, "skill/scripts/scan.mjs")
const dir = mkdtempSync(join(tmpdir(), "slop-ui-floor-gate-"))
const opts = { root: dir, disableBreaker: true }
const badImg = 'export default function App() {\n  return <img src="/x.png" />\n}\n'

try {
  const target = join(dir, "App.tsx")
  const written = evaluateEdit("write", { filePath: target, content: badImg }, opts)
  assert.equal(written.blocked, true)
  assert.deepEqual(written.violations.map((v) => [v.rule, v.lineNo]), [["ui/a11y-basics", 2]])

  const generated = evaluateEdit("write", { filePath: join(dir, "Generated.tsx"), content: "// @generated\n" + badImg }, opts)
  assert.equal(generated.blocked, false)

  writeFileSync(target, 'const ready = true\nexport default function App() {\n  return (\n    <div />\n  )\n}\n')
  const edited = evaluateEdit("edit", { filePath: target, oldString: "<div />", newString: '<img src="/x.png" />' }, opts)
  assert.equal(edited.blocked, true)
  assert.deepEqual(edited.violations.map((v) => [v.rule, v.lineNo]), [["ui/a11y-basics", 4]])

  const removalTarget = join(dir, "Remove.tsx")
  writeFileSync(removalTarget, badImg)
  const removal = evaluateEdit("edit", { filePath: removalTarget, oldString: '<img src="/x.png" />', newString: "<div />" }, opts)
  assert.equal(removal.blocked, false)

  const multi = evaluateEdit("multiedit", { filePath: target, edits: [{ oldString: "const ready = true", newString: "const ready = false" }, { oldString: "<div />", newString: '<img src="/x.png" />' }] }, opts)
  assert.equal(multi.blocked, true)
  assert.deepEqual(multi.violations.map((v) => [v.rule, v.lineNo]), [["ui/a11y-basics", 4]])

  writeFileSync(target, 'export default function App() {\n  return (\n    <div>\n      <div />\n      <div />\n    </div>\n  )\n}\n')
  const replacingAll = evaluateEdit("edit", { filePath: target, old_string: "<div />", new_string: '<img src="/x.png" />', replace_all: true }, opts)
  assert.equal(replacingAll.blocked, true)
  assert.deepEqual(replacingAll.violations.map((v) => [v.rule, v.lineNo]), [["ui/a11y-basics", 4], ["ui/a11y-basics", 5]])

  writeFileSync(target, 'const ready = true\nexport default function App() {\n  return (\n    <div />\n  )\n}\n')
  const patch = "*** Begin Patch\n*** Add File: Added.tsx\n+export default function App() {\n+  return <img src=\"/x.png\" />\n+}\n*** End Patch"
  const added = evaluateEdit("apply_patch", { patch }, opts)
  assert.equal(added.blocked, true)
  assert.deepEqual(added.violations.map((v) => [v.rule, v.lineNo]), [["ui/a11y-basics", 2]])

  const updatePatch = "*** Begin Patch\n*** Update File: App.tsx\n@@\n export default function App() {\n   return (\n-    <div />\n+    <img src=\"/x.png\" />\n   )\n }\n*** End Patch"
  const updated = evaluateEdit("apply_patch", { patch: updatePatch }, opts)
  assert.equal(updated.blocked, true)
  assert.deepEqual(updated.violations.map((v) => [v.rule, v.lineNo]), [["ui/a11y-basics", 4]])

  const eofPatch = "*** Begin Patch\n*** Update File: App.tsx\n@@\n export default function App() {\n   return (\n-    <div />\n+    <img src=\"/x.png\" />\n   )\n }\n*** End of File\n*** End Patch"
  const eofUpdated = evaluateEdit("apply_patch", { patch: eofPatch }, opts)
  assert.equal(eofUpdated.blocked, true)
  assert.deepEqual(eofUpdated.violations.map((v) => [v.rule, v.lineNo]), [["ui/a11y-basics", 4]])

  const duplicateTarget = join(dir, "Duplicate.tsx")
  const duplicateSource = 'export default function App() {\n  return (\n    <div>\n      <div />\n      <div />\n    </div>\n  )\n}\n'
  writeFileSync(duplicateTarget, duplicateSource)
  const duplicatePatch = "*** Begin Patch\n*** Update File: Duplicate.tsx\n@@\n-      <div />\n+      <img src=\"/x.png\" />\n*** End Patch"
  const duplicated = evaluateEdit("apply_patch", { patch: duplicatePatch }, opts)
  assert.equal(duplicated.blocked, true)
  assert.deepEqual(duplicated.violations.map((v) => [v.rule, v.lineNo]), [["ui/a11y-basics", 4]])

  const fuzzySource = 'export default function App() {\n  return (\n    <div>\n      <div />   \n    </div>\n  )\n}\n'
  writeFileSync(duplicateTarget, fuzzySource)
  const fuzzy = evaluateEdit("apply_patch", { patch: duplicatePatch }, opts)
  assert.equal(fuzzy.blocked, true)
  assert.deepEqual(fuzzy.violations.map((v) => [v.rule, v.lineNo]), [["ui/a11y-basics", 4]])

  writeFileSync(duplicateTarget, duplicateSource)
  const missingAnchorPatch = duplicatePatch.replace("@@\n", "@@ no such anchor\n")
  const missingAnchor = evaluateEdit("apply_patch", { patch: missingAnchorPatch }, opts)
  assert.equal(missingAnchor.blocked, true)
  assert.deepEqual(missingAnchor.violations.map((v) => [v.rule, v.lineNo]), [["ui/a11y-basics", 4]])

  const multiHunkTarget = join(dir, "MultiHunk.tsx")
  writeFileSync(multiHunkTarget, 'export default function App() {\n  return (\n    <div>\n      <div />\n      <span>one</span>\n      <div />\n      <span>two</span>\n    </div>\n  )\n}\n')
  const multiHunkPatch = "*** Begin Patch\n*** Update File: MultiHunk.tsx\n@@\n export default function App() {\n   return (\n     <div>\n-      <div />\n+      <img src=\"/x.png\" />\n       <span>one</span>\n@@\n-      <div />\n+      <img src=\"/x.png\" />\n       <span>two</span>\n*** End Patch"
  const multiHunk = evaluateEdit("apply_patch", { patch: multiHunkPatch }, opts)
  assert.equal(multiHunk.blocked, true)
  assert.deepEqual(multiHunk.violations.map((v) => [v.rule, v.lineNo]), [["ui/a11y-basics", 4], ["ui/a11y-basics", 6]])

  const configured = join(dir, "configured")
  mkdirSync(configured)
  writeFileSync(join(configured, ".stop-ai-slop.yaml"), "harnessRules:\n  ui/dead-link: error\n  ui/a11y-basics: off\n")
  const configuredOpts = { root: configured, disableBreaker: true }
  const promoted = evaluateEdit("write", { filePath: join(configured, "Link.tsx"), content: 'export default function Link() {\n  return <a href="#">Open</a>\n}\n' }, configuredOpts)
  assert.equal(promoted.blocked, true)
  assert.deepEqual(promoted.violations.map((v) => [v.rule, v.lineNo]), [["ui/dead-link", 2]])
  const disabled = evaluateEdit("write", { filePath: join(configured, "Image.tsx"), content: badImg }, configuredOpts)
  assert.equal(disabled.blocked, false)

  const payload = JSON.stringify({ tool_name: "Write", tool_input: { file_path: target, content: badImg } })
  const child = spawnSync(process.execPath, [cli, "--pre-tool"], {
    cwd: dir,
    input: payload,
    encoding: "utf8",
    env: { ...process.env, STOP_AI_SLOP_NO_BREAKER: "1", STOP_AI_SLOP_LANG: "en" },
  })
  assert.equal(child.status, 2, child.stderr)
  assert.match(child.stderr, /ui\/a11y-basics/)
  assert.match(child.stderr, /App\.tsx:2/)

  const patchPayload = JSON.stringify({ tool_name: "apply_patch", tool_input: { patch: updatePatch }, cwd: dir })
  const patchChild = spawnSync(process.execPath, [cli, "--pre-tool"], {
    cwd: dir,
    input: patchPayload,
    encoding: "utf8",
    env: { ...process.env, STOP_AI_SLOP_NO_BREAKER: "1", STOP_AI_SLOP_LANG: "en" },
  })
  assert.equal(patchChild.status, 2, patchChild.stderr)
  assert.match(patchChild.stderr, /ui\/a11y-basics/)
  assert.match(patchChild.stderr, /App\.tsx:4/)

  const auditLog = join(dir, "audit.jsonl")
  const hookEnv = { ...process.env, STOP_AI_SLOP_NO_BREAKER: "1", STOP_AI_SLOP_LANG: "en", STOP_AI_SLOP_LOG: auditLog }
  const malformedWrite = spawnSync(process.execPath, [cli, "--pre-tool"], {
    cwd: dir,
    input: JSON.stringify({ tool_name: "Write", tool_input: { file_path: "broken.ts" } }),
    encoding: "utf8",
    env: hookEnv,
  })
  assert.equal(malformedWrite.status, 0, malformedWrite.stderr)
  assert.match(malformedWrite.stderr, /could not evaluate Write payload/)
  assert.match(readFileSync(auditLog, "utf8"), /"verdict":"unevaluated".*"filePath":"broken\.ts"/)
  rmSync(auditLog, { force: true })

  const noMarkerPatch = spawnSync(process.execPath, [cli, "--pre-tool"], {
    cwd: dir,
    input: JSON.stringify({ tool_name: "apply_patch", tool_input: { patch: "diff --git a/x.ts b/x.ts" } }),
    encoding: "utf8",
    env: hookEnv,
  })
  assert.equal(noMarkerPatch.status, 0, noMarkerPatch.stderr)
  assert.match(noMarkerPatch.stderr, /could not evaluate patch payload/)
  assert.match(readFileSync(auditLog, "utf8"), /"verdict":"unevaluated".*"tool":"apply_patch"/)
  rmSync(auditLog, { force: true })

  const unreconstructable = "*** Begin Patch\n*** Update File: Missing.tsx\n@@\n-export const missing = true\n+export default function App() { return <img src=\"/x.png\" /> }\n*** End Patch"
  const missingPatch = evaluateEdit("apply_patch", { patch: unreconstructable }, opts)
  assert.deepEqual(missingPatch.unevaluatedFiles, ["Missing.tsx"])
  const missingChild = spawnSync(process.execPath, [cli, "--pre-tool"], {
    cwd: dir,
    input: JSON.stringify({ tool_name: "apply_patch", tool_input: { patch: unreconstructable }, cwd: dir }),
    encoding: "utf8",
    env: hookEnv,
  })
  assert.equal(missingChild.status, 0, missingChild.stderr)
  assert.match(missingChild.stderr, /could not reconstruct UI file Missing\.tsx/)
  assert.match(readFileSync(auditLog, "utf8"), /"verdict":"unevaluated".*"filePath":"Missing\.tsx"/)

  console.log("ui floor write gate: write/edit/multiedit/add/update-patch and pre-tool process passed")
} finally {
  rmSync(dir, { recursive: true, force: true })
}
