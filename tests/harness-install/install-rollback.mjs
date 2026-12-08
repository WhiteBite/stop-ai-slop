#!/usr/bin/env node
import assert from "node:assert/strict"
import { chmodSync, existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

import { applyInstallPlans, planInstallWrite, readInstallText } from "../../skill/scripts/src/ops/file-state/install-files.mjs"
import { MAX_INSTALL_BYTES } from "../../skill/scripts/src/ops/file-state/stable-file.mjs"

const makeRoot = () => mkdtempSync(join(tmpdir(), "slop-install-rollback-"))
const put = (root, rel, content) => { const file = join(root, rel); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, content); return file }
const planFor = (root, rel, text) => {
  const { snapshot } = readInstallText(root, rel)
  return planInstallWrite(rel, snapshot, text, "write")
}
const failingPlan = (rel) => ({ rel, snapshot: null, text: "x".repeat(MAX_INSTALL_BYTES + 1), mode: 0o644, message: "too big" })

const roots = []
try {
  {
    const root = makeRoot(); roots.push(root)
    put(root, "existing.txt", "original\n")
    const plans = [planFor(root, "existing.txt", "updated\n"), planFor(root, "nested/new.txt", "created\n"), failingPlan("oversize.txt")]
    assert.throws(() => applyInstallPlans(root, plans), /rolled back/)
    assert.equal(readFileSync(join(root, "existing.txt"), "utf8"), "original\n", "modified file not restored")
    assert.equal(existsSync(join(root, "nested/new.txt")), false, "created file not removed")
    assert.equal(existsSync(join(root, "oversize.txt")), false, "failing plan published")
  }
  {
    const root = makeRoot(); roots.push(root)
    put(root, "keep.txt", "mine\n")
    const plans = [planFor(root, "keep.txt", "theirs\n"), failingPlan("bad.txt")]
    assert.throws(() => applyInstallPlans(root, plans), /rolled back/)
    assert.equal(readFileSync(join(root, "keep.txt"), "utf8"), "mine\n")
  }
  {
    const root = makeRoot(); roots.push(root)
    const file = put(root, "mode.txt", "data\n")
    if (process.platform !== "win32") chmodSync(file, 0o640)
    const before = lstatSync(file)
    const plans = [planFor(root, "mode.txt", "changed\n"), failingPlan("bad.txt")]
    assert.throws(() => applyInstallPlans(root, plans), /rolled back/)
    const after = lstatSync(file)
    assert.equal(readFileSync(file, "utf8"), "data\n")
    if (process.platform !== "win32") assert.equal(after.mode & 0o777, before.mode & 0o777, "mode not restored")
  }
  {
    const root = makeRoot(); roots.push(root)
    const plans = [failingPlan("first.txt")]
    assert.throws(() => applyInstallPlans(root, plans), /exceeds 4 MiB/)
    assert.equal(existsSync(join(root, "first.txt")), false)
  }
  console.log("install rollback: restore, cleanup and mode preservation passed")
} finally { for (const root of roots) rmSync(root, { recursive: true, force: true }) }
