#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { applyInstallPlans, planInstallDelete, planInstallWrite, readInstallText } from "../../skill/scripts/src/ops/file-state/install-files.mjs"
import { MAX_INSTALL_BYTES, sweepStaleTemps } from "../../skill/scripts/src/ops/file-state/stable-file.mjs"

const makeRoot = () => mkdtempSync(join(tmpdir(), "slop-temp-recovery-"))
const hex = "a".repeat(24)
const tempName = (base, pid) => `.${base}.stop-ai-slop.${pid}.${hex}.tmp`
const put = (root, name, content = "x") => { const file = join(root, name); writeFileSync(file, content); return file }
const age = (file, msAgo) => { const t = new Date(Date.now() - msAgo); utimesSync(file, t, t) }

const roots = []
try {
  {
    const root = makeRoot(); roots.push(root)
    const dead = spawnSync(process.execPath, ["-e", ""], { encoding: "utf8" })
    assert.equal(dead.status, 0)
    const staleByPid = put(root, tempName("a.txt", dead.pid))
    const staleByAge = put(root, tempName("b.txt", process.ppid))
    age(staleByAge, 10 * 60 * 1000)
    const liveFresh = put(root, tempName("c.txt", process.ppid))
    const ownPid = put(root, tempName("d.txt", process.pid))
    age(ownPid, 10 * 60 * 1000)
    const foreignOld = put(root, ".e.txt.123.deadbeef.tmp")
    age(foreignOld, 10 * 60 * 1000)
    const foreignTagged = put(root, ".f.txt.stop-ai-slop-backup.tmp")
    const shortHex = put(root, `.g.txt.stop-ai-slop.${dead.pid}.abc.tmp`)
    const removed = sweepStaleTemps(root)
    assert.deepEqual(new Set(removed), new Set([".a.txt.stop-ai-slop." + dead.pid + "." + hex + ".tmp", ".b.txt.stop-ai-slop." + process.ppid + "." + hex + ".tmp"]), `unexpected sweep: ${removed}`)
    for (const kept of [liveFresh, ownPid, foreignOld, foreignTagged, shortHex]) assert.ok(existsSync(kept), `${kept} wrongly removed`)
  }
  {
    const root = makeRoot(); roots.push(root)
    const stale = put(root, tempName("target.txt", spawnSync(process.execPath, ["-e", ""], { encoding: "utf8" }).pid))
    const foreign = put(root, ".unrelated.1.abc.tmp")
    const { snapshot } = readInstallText(root, "target.txt")
    const plans = [planInstallWrite("target.txt", snapshot, "written\n", "write")]
    applyInstallPlans(root, plans)
    assert.equal(readFileSync(join(root, "target.txt"), "utf8"), "written\n")
    assert.equal(existsSync(stale), false, "stale temp not swept by applyInstallPlans")
    assert.ok(existsSync(foreign), "foreign temp removed")
  }
  {
    const root = makeRoot(); roots.push(root)
    put(root, "victim.txt", "original\n")
    const { snapshot } = readInstallText(root, "victim.txt")
    const failing = { rel: "oversize.txt", snapshot: null, text: "x".repeat(MAX_INSTALL_BYTES + 1), mode: 0o644, message: "too big" }
    assert.throws(() => applyInstallPlans(root, [planInstallDelete("victim.txt", snapshot, snapshot.bytes, "delete"), failing]), /rolled back/)
    assert.equal(readFileSync(join(root, "victim.txt"), "utf8"), "original\n", "deleted file not restored on rollback")
    assert.equal(existsSync(join(root, "oversize.txt")), false)
  }
  {
    const root = makeRoot(); roots.push(root)
    mkdirSync(join(root, "sub"))
    const dead = spawnSync(process.execPath, ["-e", ""], { encoding: "utf8" })
    const stale = put(join(root, "sub"), tempName("skip.txt", dead.pid))
    applyInstallPlans(root, [{ rel: "sub/skip.txt", message: "skipped (foreign content)" }])
    assert.equal(existsSync(stale), false, "stale temp not swept for a skipped plan's directory")
  }
  {
    const root = makeRoot(); roots.push(root)
    put(root, "changed.txt", "new bytes\n")
    const plans = [planInstallDelete("changed.txt", { bytes: Buffer.from("old bytes\n"), info: { mode: 0o100644n } }, Buffer.from("old bytes\n"), "delete")]
    applyInstallPlans(root, plans)
    assert.equal(readFileSync(join(root, "changed.txt"), "utf8"), "new bytes\n", "changed file deleted anyway")
    const gone = planInstallDelete("absent.txt", { bytes: Buffer.from("x"), info: { mode: 0o100644n } }, Buffer.from("x"), "delete")
    applyInstallPlans(root, [gone])
  }
  console.log("temp recovery: stale sweep, apply-time cleanup, delete plans and rollback passed")
} finally { for (const root of roots) rmSync(root, { recursive: true, force: true }) }
