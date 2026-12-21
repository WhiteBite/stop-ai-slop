import { gitPolicyFileAtRef, gitTreePathsAtRef, resolveCommitRef } from "../runtime/git.mjs"
import { parseConfigText } from "../runtime/config.mjs"
import { gitattrMatcherFromText } from "../generated.mjs"
import { loadBaseline } from "../baseline.mjs"

// CI gate policy must come from the merge base: the PR head controls its own working tree, so config,
// baseline and .gitattributes loaded from disk would let a change weaken the gate that scans it.
export function loadPolicyFromRef(root, policyRef) {
  const sha = resolveCommitRef(policyRef, root)
  if (sha === null) return null
  const configText = gitPolicyFileAtRef(sha, ".stop-ai-slop.yaml", root)
  const label = `${policyRef}:.stop-ai-slop.yaml`
  const config = configText === null ? null : parseConfigText(configText, label)
  const gitattrText = gitPolicyFileAtRef(sha, ".gitattributes", root)
  let gitattr = null
  if (gitattrText !== null) {
    const nestedDirs = new Set()
    for (const name of gitTreePathsAtRef(sha, root)) {
      if (name !== ".gitattributes" && name.endsWith("/.gitattributes")) nestedDirs.add(name.slice(0, -"/.gitattributes".length))
    }
    gitattr = gitattrMatcherFromText(gitattrText, (dir) => nestedDirs.has(dir))
  }
  const baselineText = gitPolicyFileAtRef(sha, "stop-ai-slop.baseline.txt", root)
  // The merged artifact is validated here so every --policy-ref mode fails closed on a malformed post-image baseline
  loadBaseline(root)
  return { sha, config, gitattr, baselineText, baselineLabel: `${policyRef}:stop-ai-slop.baseline.txt` }
}

export function policyGenContext(policy, config) {
  if (policy === null) return null
  return { gitattr: policy.gitattr, cfgPaths: config?.generatedPaths ?? [], scanGenerated: config?.scanGenerated === true }
}
