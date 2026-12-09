#!/usr/bin/env node
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { checkMetaArtifacts } from "../src/layers/meta/checks.mjs"
import { runGenerator } from "../lib/run-generator.mjs"

const target = fileURLToPath(new URL("../../../tests/oracle/v2-meta.json", import.meta.url))

const cases = [
  {
    name: "commit-slop",
    files: {
      ".gitmessage": [
        "This commit adds a comprehensive, robust, seamless overhaul of the parser.",
        "- ✨ feat: shiny new frame handling",
        "# Please enter the commit message for your changes.",
      ].join("\n"),
    },
  },
  {
    name: "commit-clean",
    files: {
      ".gitmessage": [
        "fix(parser): reject empty frames",
        "",
        "The vendor sends zero-length payloads after reconnect;",
        "treat them as EOF instead of retrying forever.",
        "# Please enter the commit message for your changes.",
      ].join("\n"),
    },
  },
  {
    name: "commit-template-file",
    files: {
      "commit.template": "This change improves the build\n- 🚀 faster CI\n",
    },
  },
  {
    name: "pr-template-slop",
    files: {
      ".github/pull_request_template.md": [
        "## Summary",
        "[Describe your changes here]",
        "## Checklist",
        "- [ ] Tests pass",
        "TBD",
      ].join("\n"),
    },
  },
  {
    name: "pr-template-clean",
    files: {
      ".github/PULL_REQUEST_TEMPLATE.md": [
        "## Summary",
        "Rewrote the frame parser; empty payloads now map to EOF.",
        "## Checklist",
        "- [ ] `node skill/scripts/scan.mjs --self-test` passes",
        "- [ ] CHANGELOG.md updated",
      ].join("\n"),
    },
    extraFiles: {
      ".github/pull_request_template/bugfix.md": "## What\n[Describe the bug and the fix]\n",
    },
  },
  {
    name: "gitlab-mr-template",
    files: {
      ".gitlab/merge_request_templates/default.md": "## Description\nTODO: fill in the details\n",
    },
  },
  {
    name: "changelog-slop",
    files: {
      "CHANGELOG.md": [
        "# Changelog",
        "## 1.2.0",
        "- various improvements and bug fixes",
        "- N/A",
        "- misc updates",
        "- fix(parser): reject empty frames, 40% faster on the bench",
      ].join("\n"),
    },
  },
  {
    name: "changelog-clean",
    files: {
      "CHANGELOG.md": [
        "# Changelog",
        "## 1.2.0",
        "- fix(parser): reject empty frames after vendor reconnect",
        "- feat(cli): add --meta flag for artifact lint",
        "",
        "## 1.1.0",
        "- docs: update install instructions for npm users",
      ].join("\n"),
    },
  },
  {
    name: "changelog-nested-and-history",
    files: {
      "packages/core/CHANGELOG.md": "## 0.3.0\n- bug fixes and enhancements\n",
      "HISTORY.txt": "Release notes\n- assorted fixes and updates\n",
      "RELEASES.md": "## 2.0\n- rework auth flow\n",
    },
  },
  {
    name: "ai-signature-density",
    files: {
      "CHANGELOG.md": [
        "# Changelog",
        "## 1.0.0",
        "- seamless integration with the vendor API",
        "- robust error handling throughout",
        "- comprehensive test coverage",
        "- fix(parser): reject empty frames",
      ].join("\n"),
    },
  },
  {
    name: "ai-signature-single-line-vocab-list",
    files: {
      "CHANGELOG.md": "## 1.0.0\n- new rule vend/ai-vocab-density: delve, pivotal, tapestry, intricate tokens\n",
    },
  },
  {
    name: "ru-generic-entry",
    files: {
      "CHANGELOG.md": "## 1.0.0\n- различные улучшения и исправления\n- fix: конкретный фикс парсера\n",
    },
  },
  {
    name: "ru-commit-opener",
    files: {
      ".gitmessage": "Этот коммит добавляет новую обработку фреймов.\n",
    },
  },
  {
    name: "extra-paths-custom",
    files: {
      "docs/release-notes.txt": "This commit adds stuff\n- various improvements\n",
      "docs/guide.md": "This commit adds stuff and various improvements here too\n",
    },
    metaArtifactPaths: ["docs/*.txt"],
  },
  {
    name: "changed-filter",
    changed: ["CHANGELOG.md"],
    files: {
      "CHANGELOG.md": "## 1.0.0\n- various improvements\n",
      ".gitmessage": "This commit adds things\n",
    },
  },
  {
    name: "suppressed-file",
    files: {
      "CHANGELOG.md": "stop-ai-slop-ignore-file meta/generic-entry\n## 1.0.0\n- various improvements\n- N/A\n",
    },
  },
  {
    name: "non-artifact-md-ignored",
    files: {
      "README.md": "This commit adds a comprehensive seamless robust overhaul.\n- various improvements\n",
      "docs/notes.markdown": "- N/A\n",
    },
  },
  {
    name: "skipped-segment",
    files: {
      "node_modules/pkg/CHANGELOG.md": "## 1.0.0\n- various improvements\n",
    },
  },
  {
    name: "empty-entry-changelog-only",
    files: {
      ".github/pull_request_template.md": "## Notes\nN/A\n- [ ] done\n",
      "CHANGELOG.md": "## 1.0.0\n-\n- TBD\n",
    },
  },
]

const root = mkdtempSync(join(tmpdir(), "slop-meta-oracle-"))
try {
  for (const c of cases) {
    const dir = join(root, c.name)
    for (const [path, text] of Object.entries({ ...c.files, ...(c.extraFiles ?? {}) })) {
      const abs = join(dir, path)
      mkdirSync(dirname(abs), { recursive: true })
      writeFileSync(abs, text)
    }
    const findings = checkMetaArtifacts(["."], dir, {
      changedFiles: c.changed ? new Set(c.changed) : null,
      metaArtifactPaths: c.metaArtifactPaths ?? [],
    })
    c.expected = findings
      .map((f) => ({ rel: f.rel, line: f.lineNo, rule: f.rule, severity: f.severity }))
      .sort((a, b) => (a.rel !== b.rel ? (a.rel < b.rel ? -1 : 1) : a.line !== b.line ? a.line - b.line : a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0))
  }
  const content = JSON.stringify({ cases }) + "\n"
  runGenerator({ name: "gen-meta-fixtures", target, content })
} finally {
  rmSync(root, { recursive: true, force: true })
}
