#!/usr/bin/env node
// Pins every PAYLOAD_DIALECTS row against the JS implementation; the Rust port in
// crates/slop-hook/src/lib.rs mirrors the same contract and must be kept in sync by hand.
import assert from "node:assert/strict"
import { shapeTool, normalizeToolArgs } from "../../skill/scripts/src/gate/gate.mjs"
import { PAYLOAD_DIALECTS as D, normalizeHookEnvelope } from "../../skill/scripts/src/gate/pretool.mjs"

const shaped = (tool, args) => shapeTool(tool, args)

for (const [spelling, expected] of [["write_file", "write"], ["WRITE_FILE", "write"], ["Write_File", "write"], ["replace", "edit"], ["REPLACE", "edit"], ["Replace", "edit"]]) {
  assert.equal(shaped(spelling, {}), expected, `alias ${spelling}`)
}
for (const name of D.mutatingToolNames) for (const spelling of [name, name.toUpperCase()]) {
  assert.equal(shaped(spelling, {}), name, `mutating ${spelling}`)
}
// apply_patch is recognized by name alone; missing patch text is handled downstream.
assert.equal(shaped(D.applyPatchToolName, {}), "apply_patch")
assert.equal(shaped("Apply_Patch", {}), "apply_patch")

// Read-only names skip before any shape inference, even with a mutating payload.
const readOnlyNames = D.readOnlyNamePattern.split("|")
assert.equal(readOnlyNames.length, 16)
for (const token of readOnlyNames) {
  assert.equal(shaped(`my_${token}_tool`, { file_path: "a.ts", content: "x" }), null, `read-only ${token}`)
}
assert.equal(shaped("read_file", { file_path: "a.ts", content: "x" }), null)

// Shape inference for unknown tool names: file path plus payload fields.
const unknown = "some_vendor_tool"
assert.equal(shaped(unknown, { file_path: "a.ts", content: "x" }), "write")
assert.equal(shaped(unknown, { filePath: "a.ts", content: "x" }), "write")
for (const [oldKey, newKey] of [["old_string", "new_string"], ["oldString", "newString"], ["old_str", "new_str"], ["old_str", "newString"], ["oldString", "new_str"]]) {
  assert.equal(shaped(unknown, { file_path: "a.ts", [oldKey]: "a", [newKey]: "b" }), "edit", `${oldKey}/${newKey}`)
}
assert.equal(shaped(unknown, { file_path: "a.ts", edits: [{ old_string: "a", new_string: "b" }] }), "multiedit")
// write wins over edit when both field sets are present; edit wins over multiedit.
assert.equal(shaped(unknown, { file_path: "a.ts", content: "x", old_string: "a", new_string: "b", edits: [] }), "write")
assert.equal(shaped(unknown, { file_path: "a.ts", old_string: "a", new_string: "b", edits: [] }), "edit")
// Patch text in any recognized field triggers the V4A path; the marker is required.
const patch = "*** Begin Patch\n*** Add File: a.ts\n+x\n*** End Patch"
for (const field of D.patchTextFields) assert.equal(shaped(unknown, { [field]: patch }), "apply_patch", field)
assert.equal(shaped(unknown, { patch: "plain text without marker" }), null)
assert.equal(shaped(unknown, { file_path: "a.ts" }), null)
assert.equal(shaped(unknown, {}), null)
assert.equal(shaped("", { file_path: "a.ts", content: "x" }), "write")

// normalizeToolArgs maps every documented spelling onto the canonical arg names.
const norm = normalizeToolArgs({ file_path: "a.ts", old_str: "o", new_str: "n", content: "c" })
assert.deepEqual(norm, { filePath: "a.ts", content: "c", oldString: "o", newString: "n", edits: undefined })
assert.equal(normalizeToolArgs({ filePath: "b.ts", oldString: "o", newString: "n" }).filePath, "b.ts")
// edits[] entries accept only old_string/oldString and new_string/newString — *_str is not picked up.
const edits = normalizeToolArgs({ edits: [{ old_str: "x", new_str: "y", old_string: "o", new_string: "n" }, { old_str: "only" }] }).edits
assert.deepEqual(edits, [{ oldString: "o", newString: "n" }, { oldString: undefined, newString: undefined }])
assert.equal(normalizeToolArgs({ edits: "nope" }).edits, "nope")

// Table self-check: the documented field lists are what the probes above exercised.
assert.deepEqual(D.pathFields, ["file_path", "filePath"])
assert.deepEqual(D.editStringFields.old, ["old_string", "oldString", "old_str"])
assert.deepEqual(D.editStringFields.new, ["new_string", "newString", "new_str"])
assert.deepEqual(D.multiEditEntryFields.old, ["old_string", "oldString"])
assert.deepEqual(D.multiEditEntryFields.new, ["new_string", "newString"])
assert.equal(D.patchMarker, "*** Begin Patch")

// Envelope dialects: Copilot camelCase normalizes onto the snake_case contract; string-encoded args parse.
const camel = normalizeHookEnvelope({ sessionId: "s", timestamp: 1, cwd: "/repo", toolName: "create", toolArgs: { filePath: "a.ts", content: "x" } })
assert.equal(camel.toolName, "create")
assert.equal(camel.copilotNative, true)
assert.equal(camel.cwd, "/repo")
assert.deepEqual(camel.toolInput, { filePath: "a.ts", content: "x" })
const camelString = normalizeHookEnvelope({ toolName: "create", toolArgs: '{"filePath":"a.ts"}' })
assert.deepEqual(camelString.toolInput, { filePath: "a.ts" })
const camelBroken = normalizeHookEnvelope({ toolName: "create", toolArgs: "{not json" })
assert.deepEqual(camelBroken.toolInput, {})
const snake = normalizeHookEnvelope({ hook_event_name: "PreToolUse", session_id: "s", cwd: "/repo", tool_name: "Write", tool_input: { file_path: "a.ts" } })
assert.equal(snake.toolName, "Write")
assert.equal(snake.copilotNative, false)
assert.equal(snake.cwd, "/repo")
const snakeString = normalizeHookEnvelope({ tool_name: "Write", tool_input: '{"file_path":"a.ts"}' })
assert.deepEqual(snakeString.toolInput, { file_path: "a.ts" })
assert.equal(normalizeHookEnvelope(null).copilotNative, false)
assert.deepEqual(normalizeHookEnvelope(null).toolInput, {})
assert.equal(normalizeHookEnvelope({ tool_name: "Write" }).cwd, undefined)
assert.equal(normalizeHookEnvelope({ toolName: "x", cwd: "" }).cwd, undefined)
// A payload carrying both spellings is treated as snake_case: Claude/PascalCase is the primary dialect.
assert.equal(normalizeHookEnvelope({ toolName: "create", tool_name: "Write", tool_input: {} }).copilotNative, false)
console.log(`hook payload dialects: ${readOnlyNames.length} read-only tokens, aliases, inferred shapes and field spellings pinned`)
