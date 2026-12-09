#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { agentHookSurfaces } from "../../skill/scripts/src/ops/install.mjs"
import { ADAPTER_DESCRIPTIONS, AGENT_HOOK_ADAPTERS, PRINTED_HOOK_ADAPTERS, RULE_ADAPTERS } from "../../skill/scripts/src/ops/harness-surfaces.mjs"
import { harness, loadRegistry, renderPath } from "../../skill/scripts/vendor/harness-kit/src/index.mjs"

const root = resolve("skill/scripts/scan.mjs"), registry = loadRegistry()
const docs = readFileSync(resolve("docs/HARNESS_SUPPORT.md"), "utf8")
const temp = realpathSync(mkdtempSync(join(tmpdir(), "slop-surface-test-")))
const ids = (items) => items.map((item) => item.id)
function unique(items) { return new Set(items).size === items.length }
function run(dir, args) {
  const env = { ...process.env }
  delete env.STOP_AI_SLOP_EXPERIMENTAL_NATIVE
  const result = spawnSync(process.execPath, [root, ...args], { cwd: dir, env, encoding: "utf8", timeout: 30000 })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  return result
}
try {
  assert.ok(unique(ids(AGENT_HOOK_ADAPTERS))); assert.ok(unique(RULE_ADAPTERS)); assert.ok(unique(PRINTED_HOOK_ADAPTERS))
  const doctor = agentHookSurfaces()
  assert.deepEqual(ids(doctor), ids(AGENT_HOOK_ADAPTERS))
  for (const adapter of AGENT_HOOK_ADAPTERS) {
    const entry = harness(registry, adapter.id)
    assert.ok(entry.hooks?.config?.project && entry.hooks.shape)
    const found = doctor.find((item) => item.id === adapter.id)
    assert.equal(found.path, renderPath(entry.hooks.config.project, { tool: "stop-ai-slop" }))
    assert.equal(found.shape, entry.hooks.shape); assert.deepEqual(found.modes, adapter.modes)
    assert.ok(ADAPTER_DESCRIPTIONS[adapter.id]); assert.ok(docs.includes(`| ${adapter.id} |`))
  }
  for (const id of RULE_ADAPTERS) {
    assert.ok(harness(registry, id).rules?.[0]?.path, `missing rules path: ${id}`)
    assert.ok(ADAPTER_DESCRIPTIONS[id]); assert.ok(docs.includes(`| ${id} |`))
  }
  for (const id of PRINTED_HOOK_ADAPTERS) {
    assert.ok(harness(registry, id).hooks?.config?.project); assert.ok(ADAPTER_DESCRIPTIONS[id]); assert.ok(docs.includes(`| ${id} |`))
  }
  for (const epistemic of [false, true]) {
    const project = join(temp, epistemic ? "epistemic" : "default")
    const { mkdirSync } = await import("node:fs"); mkdirSync(project)
    const install = run(project, epistemic ? ["--install-hooks", "--epistemic", "--allow-local-paths"] : ["--install-hooks", "--allow-local-paths"])
    for (const adapter of AGENT_HOOK_ADAPTERS) {
      const path = doctor.find((item) => item.id === adapter.id).path
      assert.equal(existsSync(join(project, path)), !adapter.optional || epistemic, `${adapter.id}: installed surface mismatch`)
      if (!adapter.optional || epistemic) {
        const config = JSON.parse(readFileSync(join(project, path), "utf8"))
        const events = adapter.kind === "root-merge" ? config : config.hooks
        assert.deepEqual(Object.keys(events), adapter.events.map((event) => event.name), adapter.id)
        if (adapter.kind === "versioned-flat") assert.equal(config.version, 1, `${adapter.id}: envelope version`)
        for (const event of adapter.events) {
          const group = events[event.name][0]
          const action = adapter.kind === "versioned-exact" || adapter.kind === "versioned-flat" ? group : group.hooks[0]
          assert.equal(action.type, "command"); assert.ok(action.command.endsWith(` ${event.mode}`), `${adapter.id}: ${event.name}`)
          assert.equal(Object.hasOwn(group, "matcher"), event.matcher === true, `${adapter.id}: matcher`)
          if (adapter.kind === "versioned-flat") assert.equal(action.timeout, 30, `${adapter.id}: flat timeout`)
        }
      }
    }
    for (const id of PRINTED_HOOK_ADAPTERS) {
      const path = renderPath(harness(registry, id).hooks.config.project, { tool: "stop-ai-slop" })
      assert.ok(install.stdout.includes(path), `${id}: missing printed snippet`)
      assert.equal(existsSync(join(project, path)), false, `${id}: snippet must not write config`)
    }
    run(project, ["--install-rules"])
    for (const id of RULE_ADAPTERS) {
      const path = renderPath(harness(registry, id).rules[0].path, { id: "stop-ai-slop", tool: "stop-ai-slop" })
      assert.ok(existsSync(join(project, path)), `${id}: declared rule was not installed`)
    }
  }
  console.log("harness surfaces: registry paths, doctor declarations, default/optional hooks, snippets and rule installs match")
} finally { rmSync(temp, { recursive: true, force: true }) }
