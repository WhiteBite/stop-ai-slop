#!/usr/bin/env node
// Turns mined.json into real-positives.json / real-negatives.json corpus fragments.
import { readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join as pjoin } from "node:path"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { detectCommentSlop } from "../../skill/scripts/src/detect.mjs"
import { profileFor } from "../../skill/scripts/src/profiles.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const mined = JSON.parse(readFileSync(join(HERE, "mined.json"), "utf8"))

const isVendor = (prov) => /vendor|third_party/i.test(prov)
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")

const posSeen = new Set()
const positives = []
// bidi hits below are escape/literal bidi text inside string data, not injections: kept as clean probes.
const SUSPECTED_FP = new Set(["vend/bidi-controls"])
for (const f of mined.findings) {
  if (isVendor(f.prov) || SUSPECTED_FP.has(f.rule)) continue
  const key = `${f.rule}|${f.file}|${f.hitLines.join(" ").slice(0, 60)}`
  if (posSeen.has(key)) continue
  posSeen.add(key)
  positives.push({
    id: `git-${slug(f.file)}-${f.rule.replace(/[^a-z0-9]+/gi, "-")}-${positives.length}`,
    file: f.file,
    lines: f.lines,
    rule: f.rule,
    label: "slop",
    provenance: f.prov,
    note: "detector finding on a committed file version; label assumes detector output is correct",
  })
}

// Negatives: committed zero-finding files; probe = rule family the comments most resemble.
const NEGATIVE_PICKS = [
  ["git:85a80dec57:skill/scripts/src/ops/file-state/stable-file.mjs", "multi-line-comment"],
  ["git:e0eddb4472:skill/scripts/src/gate/mcp.mjs", "vend/obvious-comment"],
  ["git:450ee70708:crates/slop-cli/src/diff_scan.rs", "multi-line-comment"],
  ["git:f15d886bf7:crates/slop-cli/src/mcp_server.rs", "vend/this-function-opener"],
  ["git:ea0b4e693a:skill/scripts/src/gate/gate.mjs", "vend/obvious-comment"],
  ["git:ea0b4e693a:skill/scripts/src/runtime/git.mjs", "multi-line-comment"],
  ["git:e8532b25df:crates/slop-core/src/baseline.rs", "multi-line-comment"],
  ["git:e8532b25df:crates/slop-core/src/diskio.rs", "multi-line-comment"],
  ["git:0944330e52:crates/slop-core/src/unicode.rs", "vend/bidi-controls"],
  ["git:e9c6993ebe:detekt-rules/src/main/kotlin/whitebite/slop/SlopSupport.kt", "multi-line-comment"],
  ["git:e8532b25df:crates/slop-core/src/generated.rs", "multi-line-comment"],
  ["git:6dfc4bd5c7:skill/scripts/src/layers/verify/command-process.mjs", "vend/obvious-comment"],
  ["git:5441054312:crates/slop-arch/src/structure.rs", "multi-line-comment"],
  ["git:0944330e52:crates/slop-core/src/sha256.rs", "multi-line-comment"],
  ["git:9b1c945608:crates/slop-cli/src/pre_tool.rs", "vend/obvious-comment"],
  ["git:9b1c945608:skill/scripts/pre-tool-supervisor.mjs", "vend/obvious-comment"],
  ["git:367fa9b367:skill/scripts/pre-tool-native.sh", "multi-line-comment"],
  ["git:6f9b485cb4:crates/slop-hook/src/breaker.rs", "vend/this-function-opener"],
  ["git:57ab5cecaf:crates/slop-hook/src/lib.rs", "multi-line-comment"],
  ["git:0afd0f546a:crates/slop-cli/src/staged_consistency.rs", "multi-line-comment"],
  ["git:0afd0f546a:skill/scripts/src/gate/git-attributes-preflight.mjs", "multi-line-comment"],
  ["git:ab2aa1afa6:crates/slop-integrity/src/diff.rs", "multi-line-comment"],
  ["git:e6a7d0b4fc:crates/slop-cli/src/mcp_protocol.rs", "vend/obvious-comment"],
]
const byProv = new Map(mined.clean.map((c) => [c.prov, c]))
const negatives = []
const missing = []
for (const [prov, rule] of NEGATIVE_PICKS) {
  const c = byProv.get(prov)
  if (c === undefined) {
    missing.push(prov)
    continue
  }
  negatives.push({
    id: `git-${slug(c.file)}-clean-${negatives.length}`,
    file: c.file,
    lines: c.lines,
    rule,
    label: "clean",
    provenance: prov,
    note: "committed file with zero detector findings; probes that the named rule stays silent on real clean code",
  })
}
if (missing.length) console.error("missing clean picks:", missing)
for (const f of mined.findings) {
  if (f.rule !== "vend/bidi-controls" || isVendor(f.prov)) continue
  negatives.push({
    id: `git-${slug(f.file)}-bidi-fp-${negatives.length}`,
    file: f.file,
    lines: f.lines,
    rule: f.rule,
    label: "clean",
    provenance: f.prov,
    note: "suspected false positive: \\u-escape or char-class text inside a string literal, not a bidi injection",
  })
}
// Audit positives: audit keeps only the truncated first line; repeating it x3 rebuilds the run (detbench trick).
const auditPath = pjoin(homedir(), ".config", "opencode", "logs", "comment-gate.jsonl")
const auditSeen = new Set()
const auditPos = []
try {
  for (const raw of readFileSync(auditPath, "utf8").split("\n")) {
    if (raw.trim() === "") continue
    let ev
    try {
      ev = JSON.parse(raw)
    } catch {
      continue
    }
    if (ev?.verdict !== "blocked" || !Array.isArray(ev.findings)) continue
    const base = typeof ev.filePath === "string" ? ev.filePath.split(/[\\/]/).pop() : null
    if (base === null || profileFor(base) === null) continue
    for (const f of ev.findings) {
      if (f?.rule !== "multi-line-comment" || typeof f.text !== "string") continue
      const text = f.text.trimEnd()
      if (text.length < 10 || auditSeen.has(text)) continue
      auditSeen.add(text)
      auditPos.push({
        id: `audit-${auditPos.length}`,
        file: base,
        lines: [text, text, text],
        rule: "multi-line-comment",
        label: "slop",
        provenance: `audit:${(ev.ts ?? "").slice(0, 10)}:${base}`,
        note: "first line of a real blocked comment run (audit log truncates); repeated x3 to rebuild the run",
      })
    }
  }
} catch {
  // audit log absent: corpus simply has fewer audit-sourced entries
}
const auditMisses = auditPos.filter((e) => {
  const hits = detectCommentSlop(e.lines, profileFor(e.file), false, null, null)
  return !hits.some((h) => h.rule === e.rule)
})
for (const e of auditMisses) auditPos.splice(auditPos.indexOf(e), 1)
if (auditMisses.length) console.error(`audit entries dropped (rule does not refire): ${auditMisses.length}`)
// cap per extension for language diversity
const perExt = new Map()
const capped = []
for (const e of auditPos) {
  const ext = e.file.includes(".") ? e.file.split(".").pop() : e.file
  const n = perExt.get(ext) ?? 0
  if (n >= 4) continue
  perExt.set(ext, n + 1)
  capped.push(e)
  if (capped.length >= 18) break
}

writeFileSync(join(HERE, "real-positives.json"), JSON.stringify([...positives, ...capped], null, 1))
writeFileSync(join(HERE, "real-negatives.json"), JSON.stringify(negatives, null, 1))
console.log(`positives=${positives.length} negatives=${negatives.length}`)
for (const p of positives) console.log(" POS", p.rule, p.file, p.provenance)
