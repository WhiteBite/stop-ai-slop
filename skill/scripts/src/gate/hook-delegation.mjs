export function isStagedHookInvocation(args, pathExists = () => false) {
  if (args.includes("--staged")) return true
  if (pathExists(args[0])) return false
  return args[0] === "staged" || (args[0] === "hook" && args[1] === "pre-commit")
}

export function hookRuleConfiguredActive(rule, config) {
  const positiveOverride = (config?.overrides ?? []).some((override) => {
    const severity = override.rules.get(rule.id)
    return severity !== undefined && severity !== "off"
  })
  const explicit = config?.rules?.get(rule.id) ?? config?.harnessRules?.get(rule.id)
  if (explicit !== undefined) return explicit !== "off" || positiveOverride
  if (rule.experimental === true && config?.experimentalRules === false) return positiveOverride
  return true
}

export function activeExperimentalHookRules(rules, config) {
  return rules.filter((rule) => rule.experimental === true && hookRuleConfiguredActive(rule, config))
}

export function stagedTestCoverageNeedsNode({ args, config, stagedFiles, testRules, isTestFilePath, pathExists }) {
  if (!isStagedHookInvocation(args, pathExists)) return false
  if (activeExperimentalHookRules(testRules, config).length === 0) return false
  if (!Array.isArray(stagedFiles)) return true
  return stagedFiles.some((file) => isTestFilePath(file))
}
