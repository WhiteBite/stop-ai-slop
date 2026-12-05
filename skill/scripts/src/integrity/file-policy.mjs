export const HARNESS_CONFIG_RE =
  /(?:^|\/)(?:\.stop-ai-slop\.ya?ml|\.github\/workflows\/[^/]+\.ya?ml|\.pre-commit-config\.ya?ml|lefthook\.ya?ml|\.husky\/[^/]+|\.claude\/hooks\/[^/]+|\.claude\/settings(?:\.local)?\.json|\.opencode\/plugin\/[^/]+|\.cursor\/hooks\/[^/]+|eslint\.config\.[^/]+|\.eslintrc[^/]*|biome\.jsonc?|\.?oxlintrc\.json|oxlint\.json|ruff\.toml|\.flake8|mypy\.ini|\.pylintrc|clippy\.toml|\.golangci\.ya?ml|detekt\.ya?ml|tsconfig(?:\.[^/]+)?\.json|jest\.config\.[^/]+|vitest\.config\.[^/]+|pytest\.ini)$/i

export const BASELINE_FILE_RE =
  /(?:^|\/)(?:stop-ai-slop\.baseline\.txt|\.eslint-baseline[^/]*|phpstan-baseline\.neon|mypy-baseline[^/]*|detekt-baseline\.xml|rubocop_todo\.yml|psalm-baseline\.xml)$/i


export function isHarnessConfig(rel) {
  return HARNESS_CONFIG_RE.test(String(rel).replaceAll("\\", "/"))
}

export function isBaselineFile(rel) {
  return BASELINE_FILE_RE.test(String(rel).replaceAll("\\", "/"))
}

