// stop-ai-slop-ignore-file multi-line-comment vend/bidi-controls -- corpus fixture data intentionally contains slop text
// Hand-authored synthetic corpus entries; borderline cases carry a review note.
const ZWSP = String.fromCodePoint(0x200b)
const WJ = String.fromCodePoint(0x200d)
const FSI = String.fromCodePoint(0x2060)
const BOM = String.fromCodePoint(0xfeff)
const RLO = String.fromCodePoint(0x202e)
const RLM = String.fromCodePoint(0x200f)

const e = (id, file, rule, label, lines, extra = {}) => ({
  id,
  file,
  rule,
  label,
  lines,
  provenance: "synthetic",
  ...extra,
})

// Theme context for ui/token-* entries; score.mjs rebuilds Maps from this shape.
const UI_THEME = {
  cssVars: [
    ["--color-primary", "#3b82f6"],
    ["--color-surface", "#ffffff"],
    ["--space-md", "16px"],
    ["--space-lg", "24px"],
  ],
  allowTokens: [],
  sources: ["tokens.json", "tailwind.config.js"],
  designMd: null,
  tokens: [
    ["color.primary", { value: "#3b82f6", kind: "dtcg" }],
    ["color.surface", { value: "#ffffff", kind: "dtcg" }],
    ["color.muted", { value: "#64748b", kind: "dtcg" }],
    ["space.sm", { value: "8px", kind: "dtcg" }],
    ["space.md", { value: "16px", kind: "dtcg" }],
    ["space.lg", { value: "24px", kind: "dtcg" }],
    ["space.xl", { value: "32px", kind: "dtcg" }],
    ["tailwind.spacing.4", { value: "16px", kind: "tailwind" }],
  ],
}

export const SYNTHETIC = [
  // multi-line-comment: languages the git history did not cover
  e("syn-ml-py-1", "worker.py", "multi-line-comment", "slop", [
    "# normalize the payload before validation",
    "# the schema rejects unknown keys anyway",
    "",
    "def ingest(payload):",
    "    return normalize(payload)",
  ]),
  e("syn-ml-go-1", "retry.go", "multi-line-comment", "slop", [
    "// the vendor endpoint flakes under load",
    "// callers must not see the intermediate 503",
    "// so we retry with jittered backoff",
    "",
    "func call() error {",
    "\treturn doCall()",
    "}",
  ]),
  e("syn-ml-rs-1", "encoder.rs", "multi-line-comment", "slop", [
    "// frame header is big-endian per spec section 4",
    "// the length field counts payload bytes only",
    "",
    "pub fn encode(frame: &[u8]) -> Vec<u8> {",
    "    frame.to_vec()",
    "}",
  ]),
  e("syn-ml-yml-1", "deploy.yml", "multi-line-comment", "slop", [
    "# blue-green deploy: keep both revisions",
    "# the smoke test decides which one serves",
    "replicas: 2",
  ]),
  e("syn-ml-sql-1", "report.sql", "multi-line-comment", "slop", [
    "-- vendor dashboard expects uppercase aliases",
    "-- lowercase aliases render as raw SQL",
    "SELECT id AS TOTAL FROM orders;",
  ]),
  e("syn-ml-lua-1", "socket.lua", "multi-line-comment", "slop", [
    "-- socket stays non-blocking for the whole session",
    "-- a blocking recv here would stall the main loop",
    "local sock = assert(connect(host, port))",
  ]),
  e("syn-ml-hs-1", "Parser.hs", "multi-line-comment", "slop", [
    "-- the grammar is LL(1) so no backtracking is needed",
    "-- left recursion was removed during the rewrite",
    "parseExpr :: Parser Expr",
    "parseExpr = undefined",
  ]),
  e("syn-ml-neg-jsdoc", "parse.ts", "multi-line-comment", "clean", [
    "/**",
    " * Parses an HTTP header block into a map.",
    " * Keys are lowercased; duplicate keys keep the last value.",
    " */",
    "export function parseHeaders(raw: string): Map<string, string> {",
    "  return new Map()",
    "}",
  ], { note: "JSDoc contract block is exempt" }),
  e("syn-ml-neg-why2", "slot.mjs", "multi-line-comment", "clean", [
    "// reset the cursor here because the slot is freed below",
    "// and the next reader starts from the head",
    "cursor = head",
  ], { note: "two-line run carrying a why-marker is exempt" }),
  e("syn-ml-neg-license", "lib.js", "multi-line-comment", "clean", [
    "// Copyright 2024 Example Corp. All rights reserved.",
    "// SPDX-License-Identifier: MIT",
    "//",
    "// Permission is hereby granted, free of charge, to any person",
    "// obtaining a copy of this software and associated documentation",
    "",
    "export const VERSION = \"1.0.0\"",
  ], { note: "license run is exempt" }),
  e("syn-ml-neg-godoc", "parse.go", "multi-line-comment", "clean", [
    "// Parse reads a config file and returns its parsed form.",
    "// It is the only entry point callers should use.",
    "func Parse(path string) (Config, error) {",
    "\treturn Config{}, nil",
    "}",
  ], { note: "goDoc run before a matching declaration is exempt" }),
  e("syn-ml-neg-rustdoc", "lib.rs", "multi-line-comment", "clean", [
    "//! Bounded optimistic file snapshots.",
    "//! Not a transaction; callers must re-validate.",
    "",
    "/// Rejects inputs larger than the snapshot budget.",
    "/// Returns the raw bytes on success.",
    "pub fn snapshot(path: &str) -> Vec<u8> {",
    "    Vec::new()",
    "}",
  ], { note: "rustdoc /// and //! runs are doc-exempt" }),
  e("syn-ml-neg-gherkin", "checkout.feature", "multi-line-comment", "clean", [
    "# Given a cart with two items",
    "# When the customer checks out",
    "# Then the order is created",
    "Feature: checkout",
  ], { note: "gherkin disables multi-line" }),
  e("syn-ml-neg-split", "a.py", "multi-line-comment", "clean", [
    "# first note about imports",
    "import os",
    "# second note about the loop",
    "for i in range(3):",
    "    print(i)",
  ], { note: "single comment lines separated by code form no run" }),

  // changelog-marker
  e("syn-cl-en-pair", "poll.ts", "changelog-marker", "slop", [
    "// Previously the client polled every second; instead of that we now stream events.",
    "export const connect = () => stream()",
  ], { note: "two weak markers in one comment run" }),
  e("syn-cl-ru-pair", "cache.py", "changelog-marker", "slop", [
    "# Раньше токен обновлялся на каждый запрос, теперь он кешируется.",
    "TOKEN = refresh()",
  ]),
  e("syn-cl-strong-rs", "lock.rs", "changelog-marker", "slop", [
    "// The old code kept the mutex across the await; the new one drops it first.",
    "let guard = mutex.lock().await;",
  ]),
  e("syn-cl-de-pair", "io.go", "changelog-marker", "slop", [
    "// Früher war das Lesen synchron, stattdessen machen wir es async.",
    "func read() {}",
  ]),
  e("syn-cl-thisfixes", "race.mjs", "changelog-marker", "slop", [
    "// This fixes the double-submit race in the form handler.",
    "form.onsubmit = submitOnce",
  ]),
  e("syn-cl-inline-pair", "cfg.js", "changelog-marker", "slop", [
    "const retries = 3 // previously retried 5 times, instead of that we now use 3",
  ]),
  e("syn-cl-neg-lone", "doc.js", "changelog-marker", "clean", [
    "// retries instead of failing immediately on a flaky link",
    "const n = retry(fn)",
  ], { note: "single weak marker is ordinary prose" }),
  e("syn-cl-neg-wasnow", "hist.py", "changelog-marker", "clean", [
    "# the flag was renamed during the migration and is now stable",
    "FLAG = True",
  ], { note: "\"was\" without the now-comma pattern stays silent" }),

  // long-comment
  e("syn-lc-js", "ingest.mjs", "long-comment", "slop", [
    "// " + "x".repeat(130),
    "export const run = () => 1",
  ]),
  e("syn-lc-py", "report.py", "long-comment", "slop", [
    "# " + "y".repeat(125),
    "def build():",
    "    return 1",
  ]),
  e("syn-lc-ru", "parser.go", "long-comment", "slop", [
    "// " + "очень длинный комментарий без всякой причины ".repeat(4),
    "func Parse() {}",
  ]),
  e("syn-lc-neg-why", "slot.ts", "long-comment", "clean", [
    "// " + "constraint explanation that legitimately runs long ".repeat(3) + " because the upstream contract requires it",
    "const v = 1",
  ], { note: "why-marker exempts long comments" }),
  e("syn-lc-neg-url", "api.mjs", "long-comment", "clean", [
    "// see https://example.com/spec/v2/very/long/path/section#anchor for the full contract " + "padding".repeat(10),
    "const v = 1",
  ], { note: "long spec link exempts long comments" }),
  e("syn-lc-neg-doc", "mod.js", "long-comment", "clean", [
    "/** " + "z".repeat(140) + " */",
    "export const x = 1",
  ], { note: "doc-block lines are exempt" }),
  e("syn-lc-neg-120", "edge.py", "long-comment", "clean", [
    "# " + "q".repeat(118),
    "x = 1",
  ], { note: "exactly at the 120 boundary stays silent" }),

  // vend/step-numbered
  e("syn-st-js", "setup.mjs", "vend/step-numbered", "slop", [
    "// Step 1: normalize the incoming payload",
    "const p = normalize(input)",
  ]),
  e("syn-st-ru", "sync.py", "vend/step-numbered", "slop", [
    "# Шаг 2: провалидировать схему ответа",
    "validate(resp)",
  ]),
  e("syn-st-bare", "net.rs", "vend/step-numbered", "slop", [
    "// 3. отправить запрос и дождаться ответа",
    "send(req);",
  ]),
  e("syn-st-es", "io.lua", "vend/step-numbered", "slop", [
    "-- Paso 2: abrir el socket de configuración",
    "local s = connect()",
  ]),
  e("syn-st-neg-doc", "run.ts", "vend/step-numbered", "clean", [
    "/**",
    " * Step 1: validate input. Step 2: dispatch.",
    " */",
    "export function run() {}",
  ], { note: "doc-block is exempt" }),
  e("syn-st-neg-version", "cfg.py", "vend/step-numbered", "clean", [
    "# requires python 3.11 or newer for the new parser",
    "import sys",
  ], { note: "version numbers are not step markers" }),
  e("syn-st-neg-protocol", "proto.mjs", "vend/step-numbered", "clean", [
    "// vendor handshake: 1. send HELLO, 2. wait ACK, 3. send DATA",
    "send(\"HELLO\")",
  ], { note: "borderline: external protocol numbering; rule has no protocol exemption" }),

  // vend/section-divider
  e("syn-sd-js", "big.mjs", "vend/section-divider", "slop", [
    "// ====================",
    "const a = 1",
  ]),
  e("syn-sd-py", "tool.py", "vend/section-divider", "slop", [
    "# ================================",
    "def h():",
    "    pass",
  ]),
  e("syn-sd-go", "svc.go", "vend/section-divider", "slop", [
    "// ******************************",
    "func svc() {}",
  ]),
  e("syn-sd-html", "page.html", "vend/section-divider", "slop", [
    "<!-- ==================== -->",
    "<div></div>",
  ], { note: "documents a likely miss: the --> suffix keeps the stripped text off the divider charset" }),
  e("syn-sd-neg-code", "str.mjs", "vend/section-divider", "clean", [
    "const ruler = \"--------------------\"",
    "export { ruler }",
  ], { note: "divider characters inside a string literal are code" }),
  e("syn-sd-neg-doc", "blk.c", "vend/section-divider", "clean", [
    "/*",
    " * --------------------------------------------------",
    " * padding line inside a doc-style block",
    " */",
    "int x;",
  ], { note: "borderline: divider inside a block comment still fires (no doc exemption)" }),

  // vend/markdown-in-comment
  e("syn-mm-js", "old.mjs", "vend/markdown-in-comment", "slop", [
    "// **Deprecated**: use parseV2 instead of this entry point",
    "export const old = () => 1",
  ]),
  e("syn-mm-py", "notes.py", "vend/markdown-in-comment", "slop", [
    "# - first maintenance step",
    "# - second maintenance step",
    "x = 1",
  ]),
  e("syn-mm-sql", "cols.sql", "vend/markdown-in-comment", "slop", [
    "-- | column | type | note |",
    "SELECT 1;",
  ]),
  e("syn-mm-neg-jsdoc", "doc.ts", "vend/markdown-in-comment", "clean", [
    "/**",
    " * **Deprecated** since 2.0.",
    " * - kept for binary compatibility",
    " */",
    "export const d = 1",
  ], { note: "doc-block markdown is exempt" }),
  e("syn-mm-neg-mid", "note.mjs", "vend/markdown-in-comment", "clean", [
    "// the flag -debug toggles verbose logging",
    "const v = 1",
  ], { note: "a dash mid-sentence is not a markdown list" }),
  e("syn-mm-neg-onepipe", "t.mjs", "vend/markdown-in-comment", "clean", [
    "// format is key | value pairs separated by spaces",
    "const v = 1",
  ], { note: "a lone pipe is not a table row" }),

  // vend/this-function-opener
  e("syn-to-js", "merge.mjs", "vend/this-function-opener", "slop", [
    "// This function merges the two sorted runs into one",
    "export function merge(a, b) { return a.concat(b) }",
  ]),
  e("syn-to-ru", "check.py", "vend/this-function-opener", "slop", [
    "# Эта функция проверяет контрольную сумму пакета",
    "def verify(data): return True",
  ]),
  e("syn-to-de", "load.go", "vend/this-function-opener", "slop", [
    "// Diese Funktion lädt die Konfiguration aus der Datei",
    "func Load() {}",
  ]),
  e("syn-to-fr", "tri.lua", "vend/this-function-opener", "slop", [
    "-- Cette fonction trie le tableau en place",
    "local function sort(t) end",
  ]),
  e("syn-to-es", "norm.rb", "vend/this-function-opener", "slop", [
    "# Esta función normaliza la entrada del usuario",
    "def normalize(x); x; end",
  ]),
  e("syn-to-neg-jsdoc", "api.ts", "vend/this-function-opener", "clean", [
    "/**",
    " * This function fetches the current session.",
    " * It never caches the result.",
    " */",
    "export function session() { return null }",
  ], { note: "borderline: this-opener is not doc-gated, JSDoc may be flagged" }),
  e("syn-to-neg-mid", "util.mjs", "vend/this-function-opener", "clean", [
    "// callers should know this function is reentrant",
    "export const f = () => 1",
  ], { note: "opener must start the comment" }),

  // vend/file-summary-header
  e("syn-fh-js", "csv.mjs", "vend/file-summary-header", "slop", [
    "// CSV parser for the ingest pipeline",
    "// Handles quoted fields, escaped commas and CRLF endings",
    "",
    "export function parseCsv(text) { return text.split(\"\\n\") }",
  ]),
  e("syn-fh-py", "worker.py", "vend/file-summary-header", "slop", [
    "# Retry helper for flaky upstream calls",
    "# Exponential backoff with full jitter",
    "# Used by the sync worker and the webhook handler",
    "",
    "def retry(fn): return fn()",
  ]),
  e("syn-fh-rs", "metrics.rs", "vend/file-summary-header", "slop", [
    "// Metrics exporter for the collector",
    "// Pushes gauges over UDP every 15 seconds",
    "",
    "pub fn push() {}",
  ]),
  e("syn-fh-neg-license", "app.js", "vend/file-summary-header", "clean", [
    "// Copyright 2024 Example Corp.",
    "// SPDX-License-Identifier: Apache-2.0",
    "",
    "export const main = () => 1",
  ], { note: "license header is exempt" }),
  e("syn-fh-neg-doc", "lib.py", "vend/file-summary-header", "clean", [
    "\"\"\"Module docstring: retry helpers with jittered backoff.",
    "\"\"\"",
    "",
    "def retry(fn): return fn()",
  ], { note: "docstring header is exempt" }),
  e("syn-fh-neg-one", "single.mjs", "vend/file-summary-header", "clean", [
    "// entry point for the worker",
    "const main = () => 1",
  ], { note: "a single header line is below the 2-line threshold" }),
  e("syn-fh-neg-late", "late.py", "vend/file-summary-header", "clean", [
    "import os",
    "",
    "# section note about the loop below",
    "# and why it is bounded",
    "for i in range(3):",
    "    print(i)",
  ], { note: "header must be at the top of the file" }),

  // vend/generic-todo
  e("syn-todo-js", "queue.mjs", "vend/generic-todo", "slop", [
    "// TODO: wire up the retry budget from config",
    "const q = []",
  ]),
  e("syn-todo-py", "net.py", "vend/generic-todo", "slop", [
    "# FIXME handle the empty upstream response",
    "def fetch(): return None",
  ]),
  e("syn-todo-go", "shim.go", "vend/generic-todo", "slop", [
    "// XXX temporary shim until the upstream client lands",
    "func Shim() {}",
  ]),
  e("syn-todo-neg-ticket", "task.py", "vend/generic-todo", "clean", [
    "# TODO ABC-123: drop the workaround after the upstream fix",
    "x = 1",
  ], { note: "ticket-carrying TODO is exempt" }),
  e("syn-todo-neg-word", "plan.mjs", "vend/generic-todo", "clean", [
    "// the todo list is rendered by the sidebar component",
    "const v = 1",
  ], { note: "TODO must lead the comment" }),
  e("syn-todo-neg-jsdoc", "api.ts", "vend/generic-todo", "clean", [
    "/**",
    " * @todo expose the pagination cursor",
    " */",
    "export function page() { return null }",
  ], { note: "@todo tag does not start with the TODO marker" }),
  e("syn-todo-neg-docstr", "mod.py", "vend/generic-todo", "clean", [
    "\"\"\"",
    "TODO: revisit once the vendor SDK ships v3",
    "\"\"\"",
    "x = 1",
  ], { note: "borderline: TODO inside a docstring may still fire (no doc gate on this rule)" }),

  // vend/ticket-ref (needs options.ticketPattern)
  e("syn-tr-pos", "migrate.py", "vend/ticket-ref", "slop", [
    "# контекст миграции см. в PROJ-482",
    "x = 1",
  ], { options: { ticketPattern: "[A-Z]+-\\d+" }, note: "bare ticket ref without TODO fires only when ticketPattern is configured" }),
  e("syn-tr-pos2", "deploy.sh", "vend/ticket-ref", "slop", [
    "# rollback steps are tracked under OPS-77",
    "echo ok",
  ], { options: { ticketPattern: "[A-Z]+-\\d+" } }),
  e("syn-tr-neg-notodo", "migrate.py", "vend/ticket-ref", "clean", [
    "# контекст миграции см. в PROJ-482",
    "x = 1",
  ], { note: "rule is inert without ticketPattern" }),
  e("syn-tr-neg-todo", "task.py", "vend/ticket-ref", "clean", [
    "# TODO PROJ-482: снять воркэраунд после апстрима",
    "x = 1",
  ], { options: { ticketPattern: "[A-Z]+-\\d+" }, note: "TODO with ticket is exempt even with ticketPattern" }),
  e("syn-tr-neg-issue", "bug.js", "vend/ticket-ref", "clean", [
    "// regression covered by #482 in the tracker",
    "const v = 1",
  ], { options: { ticketPattern: "#?\\d+" }, note: "issue links are exempt" }),

  // vend/cross-file-ref
  e("syn-cfr-py", "app.py", "vend/cross-file-ref", "slop", [
    "# retry logic lives in lib/retry.py:42",
    "import lib.retry",
  ]),
  e("syn-cfr-ts", "index.ts", "vend/cross-file-ref", "slop", [
    "// timeout tuned in config/http.ts:17",
    "export const t = 1",
  ]),
  e("syn-cfr-rs", "main.rs", "vend/cross-file-ref", "slop", [
    "// mirrors encoder.rs:88 for the wire format",
    "fn main() {}",
  ]),
  e("syn-cfr-neg-url", "doc.mjs", "vend/cross-file-ref", "clean", [
    "// anchor link https://github.com/acme/lib/blob/main/src/util.ts#L12",
    "const v = 1",
  ], { note: "URLs with #L anchors are exempt" }),
  e("syn-cfr-neg-host", "net.py", "vend/cross-file-ref", "clean", [
    "# the db lives on db-host:5432 inside the vpc",
    "x = 1",
  ], { note: "host:port pairs are exempt" }),
  e("syn-cfr-neg-noline", "cfg.mjs", "vend/cross-file-ref", "clean", [
    "// defaults mirror deploy/prod.yaml, keep them in sync",
    "const v = 1",
  ], { note: "file mention without a line number is fine" }),

  // vend/obvious-comment
  e("syn-oc-js", "users.mjs", "vend/obvious-comment", "slop", [
    "// returns the user count",
    "function getUserCount() {",
    "  return users.length",
    "}",
  ]),
  e("syn-oc-py", "stats.py", "vend/obvious-comment", "slop", [
    "# returns the retry count",
    "def get_count():",
    "    return retries",
  ]),
  e("syn-oc-rs", "iter.rs", "vend/obvious-comment", "slop", [
    "// skips empty frame",
    "fn next(&mut self) -> Option<Frame> {",
    "    self.buf.pop()",
    "}",
  ]),
  e("syn-oc-neg-why", "net.mjs", "vend/obvious-comment", "clean", [
    "// fetches the user because the session token expired",
    "async function getUser() {",
    "  return api.user()",
    "}",
  ], { note: "why-marker exempts obvious comments" }),
  e("syn-oc-neg-nomatch", "calc.py", "vend/obvious-comment", "clean", [
    "# handles edge cases gracefully",
    "def run():",
    "    return compute()",
  ], { note: "comment words absent from the code line are not a restatement" }),
  e("syn-oc-neg-long", "note.mjs", "vend/obvious-comment", "clean", [
    "// this is a somewhat longer explanatory note about the module",
    "const x = 1",
  ], { note: "over six content words is not an obvious restatement" }),

  // vend/ai-plan-narration
  e("syn-apn-js", "retry.mjs", "vend/ai-plan-narration", "slop", [
    "// per the spec we retry exactly three times",
    "const n = 3",
  ]),
  e("syn-apn-ru", "cache.py", "vend/ai-plan-narration", "slop", [
    "# как было запрошено, кэшируем результат на минуту",
    "TTL = 60",
  ]),
  e("syn-apn-en", "ask.ts", "vend/ai-plan-narration", "slop", [
    "// as instructed, the timeout stays at 30s",
    "const t = 30",
  ]),
  e("syn-apn-neg-todo", "spec.py", "vend/ai-plan-narration", "clean", [
    "# TODO ABC-123: per the spec add the retry budget",
    "x = 1",
  ], { note: "TODO carrying a ticket is exempt" }),
  e("syn-apn-neg-plain", "plain.mjs", "vend/ai-plan-narration", "clean", [
    "// spec-compliant retry logic with jittered backoff",
    "const v = 1",
  ], { note: "no plan/spec/task reference pattern" }),
  e("syn-apn-neg-doc", "api.ts", "vend/ai-plan-narration", "clean", [
    "/**",
    " * Per the spec, retries are bounded at three attempts.",
    " */",
    "export function f() { return 1 }",
  ], { note: "borderline: plan narration is not doc-gated" }),

  // vend/ai-vocab-density
  e("syn-avd-js", "core.mjs", "vend/ai-vocab-density", "slop", [
    "// this pivotal change bolsters reliability across the board",
    "const a = fix()",
    "// we delve into the intricate interplay of the caches",
    "const b = run()",
  ]),
  e("syn-avd-py", "model.py", "vend/ai-vocab-density", "slop", [
    "# a crucial and meticulous refactor of the pipeline",
    "x = 1",
    "# the vibrant tapestry of providers stays unchanged",
    "y = 2",
  ]),
  e("syn-avd-neg-two", "few.mjs", "vend/ai-vocab-density", "clean", [
    "// a pivotal but small fix",
    "const a = 1",
    "// delve into details only when needed",
    "const b = 2",
  ], { note: "only two distinct vocab words, below the density threshold" }),
  e("syn-avd-neg-doc", "api.ts", "vend/ai-vocab-density", "clean", [
    "/**",
    " * A crucial, pivotal and intricate redesign.",
    " * The tapestry of providers is meticulously preserved.",
    " */",
    "export const v = 1",
  ], { note: "doc-block comment lines do not feed the vocab counter" }),

  // vend/research-citation
  e("syn-rc-js", "cluster.mjs", "vend/research-citation", "slop", [
    "// merge strategy follows (Smith et al., 2019)",
    "const v = merge()",
  ]),
  e("syn-rc-py", "tree.py", "vend/research-citation", "slop", [
    "# высота дерева ограничена 2·log(n) (Иванов и др., 2021)",
    "def h(t): return 1",
  ]),
  e("syn-rc-arxiv", "model.go", "vend/research-citation", "slop", [
    "// sampling follows the scheme in arXiv:2301.12345",
    "func Sample() {}",
  ]),
  e("syn-rc-neg-rfc", "http.mjs", "vend/research-citation", "clean", [
    "// caching rules per RFC 9111 section 4",
    "const v = 1",
  ], { note: "RFC references are not author-year citations" }),
  e("syn-rc-neg-doc", "algo.ts", "vend/research-citation", "clean", [
    "/**",
    " * Based on the analysis of Doe et al., 2020.",
    " */",
    "export function f() { return 1 }",
  ], { note: "doc-block citations are exempt" }),

  // vend/self-suppression (diffMode only)
  e("syn-ss-pos", "hack.mjs", "vend/self-suppression", "slop", [
    "// stop-ai-slop-ignore-next-line",
    "// Step 1: do the legacy dance",
    "const v = 1",
  ], { diff: true, note: "list-less suppression directive in a diff is self-amnesty" }),
  e("syn-ss-pos-file", "bulk.py", "vend/self-suppression", "slop", [
    "# stop-ai-slop-ignore-file",
    "# TODO: clean this module up later",
    "x = 1",
  ], { diff: true }),
  e("syn-ss-neg-list", "ok.mjs", "vend/self-suppression", "clean", [
    "// stop-ai-slop-ignore-next-line vend/step-numbered -- numbering comes from the external protocol",
    "// Step 1: send HELLO per vendor spec",
    "const v = 1",
  ], { diff: true, note: "explicit rule list is a reviewed suppression" }),
  e("syn-ss-neg-nodiff", "full.mjs", "vend/self-suppression", "clean", [
    "// stop-ai-slop-ignore-next-line",
    "// Step 1: do the legacy dance",
    "const v = 1",
  ], { note: "self-suppression only applies in diff mode" }),

  // vend/cjk-noise
  e("syn-cjk-js", "i18n.mjs", "vend/cjk-noise", "slop", [
    "const label = \"状态OK\"",
    "export { label }",
  ], { note: "CJK glued to Latin inside a string literal" }),
  e("syn-cjk-py", "ui.py", "vend/cjk-noise", "slop", [
    "name = \"用户user\"",
    "print(name)",
  ]),
  e("syn-cjk-neg-comment", "i18n.py", "vend/cjk-noise", "clean", [
    "# 状态检查通过，用户看到的是本地化文案",
    "LABEL = \"OK\"",
  ], { note: "legitimate CJK comment without Latin adjacency" }),
  e("syn-cjk-neg-string", "tabs.mjs", "vend/cjk-noise", "clean", [
    "const TABS = { home: \"首页\", settings: \"设置\" }",
    "export { TABS }",
  ], { note: "pure-CJK i18n strings are fine" }),

  // vend/zero-width-chars
  e("syn-zw-js", "evil.mjs", "vend/zero-width-chars", "slop", [
    `const a = "x${ZWSP}y"`,
    "export { a }",
  ]),
  e("syn-zw-py", "note.py", "vend/zero-width-chars", "slop", [
    `# hidden${FSI}marker in a comment`,
    "x = 1",
  ]),
  e("syn-zw-badzwj", "emoji.mjs", "vend/zero-width-chars", "slop", [
    `const s = "a${WJ}b"`,
    "export { s }",
  ], { note: "ZWJ not between two emoji is flagged" }),
  e("syn-zw-neg-emoji", "fam.mjs", "vend/zero-width-chars", "clean", [
    "const family = \"👨‍👩‍👧‍👦\"",
    "export { family }",
  ], { note: "emoji ZWJ sequences are legitimate" }),
  e("syn-zw-neg-bom", "bom.mjs", "vend/zero-width-chars", "clean", [
    `${BOM}// leading BOM is allowed once`,
    "export const v = 1",
  ], { note: "a single leading BOM is exempt" }),

  // vend/bidi-controls
  e("syn-bidi-js", "spoof.mjs", "vend/bidi-controls", "slop", [
    `const url = "https://ex${RLO}ample.com"`,
    "export { url }",
  ]),
  e("syn-bidi-py", "name.py", "vend/bidi-controls", "slop", [
    `user = "admin${RLO}resu"`,
    "print(user)",
  ]),
  e("syn-bidi-escape", "esc.mjs", "vend/bidi-controls", "slop", [
    'const s = "\\u202egnp.exe"',
    "export { s }",
  ], { note: "literal \\u202e escape text is treated as a bidi control" }),
  e("syn-bidi-neg-rlm-comment", "he.py", "vend/bidi-controls", "clean", [
    `# שם המשתמש ${RLM}יציב`,
    "name = \"admin\"",
  ], { note: "directional mark inside a comment is legitimate RTL typography" }),
  e("syn-bidi-neg-rlm-escape-comment", "he2.py", "vend/bidi-controls", "clean", [
    '# הימנעות מסדר ויזואלי מטעה via \\u200f marks',
    "x = 1",
  ], { note: "\\u200f escape text inside a comment is not checked" }),

  // ui/* craft floor (static source rules via checkUiFile)
  e("syn-ui-vp-missing", "page.html", "ui/viewport-meta", "slop", [
    "<!doctype html>",
    '<html lang="en"><head><title>t</title></head><body><p>hi</p></body></html>',
  ]),
  e("syn-ui-vp-zoom-off", "page.html", "ui/viewport-meta", "slop", [
    '<html lang="en"><head><meta name="viewport" content="width=device-width, user-scalable=no"></head><body>x</body></html>',
  ]),
  e("syn-ui-vp-maxscale", "page.html", "ui/viewport-meta", "slop", [
    '<html lang="en"><head><meta name="viewport" content="width=device-width, maximum-scale=1.0"></head><body>x</body></html>',
  ]),
  e("syn-ui-vp-ok", "page.html", "ui/viewport-meta", "clean", [
    '<html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=5"></head><body>x</body></html>',
  ]),
  e("syn-ui-vp-fragment", "card.html", "ui/viewport-meta", "clean", [
    '<div class="card"><h2>Title</h2><p>fragment without an html tag</p></div>',
  ], { note: "fragments/components are not full documents" }),
  e("syn-ui-dead-hash", "nav.html", "ui/dead-link", "slop", [
    '<html lang="en"><body><a href="#">Learn more</a></body></html>',
  ]),
  e("syn-ui-dead-js", "nav.html", "ui/dead-link", "slop", [
    '<html lang="en"><body><a href="javascript:void(0)">Click</a></body></html>',
  ]),
  e("syn-ui-dead-empty", "nav.html", "ui/dead-link", "slop", [
    '<html lang="en"><body><a href="">Empty</a></body></html>',
  ]),
  e("syn-ui-dead-ok", "nav.html", "ui/dead-link", "clean", [
    '<html lang="en"><body><a href="/pricing">Pricing</a><a href="#section">Jump</a><a href="https://x.dev/a">Ext</a></body></html>',
  ], { note: "real paths and in-page anchors are fine" }),
  e("syn-ui-ph-dummyimage", "gallery.html", "ui/placeholder-asset", "slop", [
    '<html lang="en"><body><img src="https://dummyimage.com/300x200" alt="x"></body></html>',
  ]),
  e("syn-ui-ph-placeholdit", "gallery.html", "ui/placeholder-asset", "slop", [
    '<html lang="en"><body><img src="https://placehold.it/200x100" alt="x"></body></html>',
  ]),
  e("syn-ui-ph-name", "team.html", "ui/placeholder-asset", "slop", [
    '<html lang="en"><body><p>John Doe</p></body></html>',
  ]),
  e("syn-ui-ph-todo", "page.html", "ui/placeholder-asset", "slop", [
    '<html lang="en"><body><p>TODO: wire the hero copy</p></body></html>',
  ]),
  e("syn-ui-ph-neg-name", "team.html", "ui/placeholder-asset", "clean", [
    '<html lang="en"><body><p>John Doerflinger</p><p>Jane Smith</p></body></html>',
  ], { note: "only exact John/Jane Doe persona names fire" }),
  e("syn-ui-ph-neg-todo-comment", "page.html", "ui/placeholder-asset", "clean", [
    "<html lang=\"en\"><body><!-- TODO: hidden --><p>ok</p></body></html>",
  ], { note: "TODO inside an HTML comment is not rendered" }),
  e("syn-ui-label-bare", "form.html", "ui/placeholder-as-label", "slop", [
    '<html lang="en"><body><input type="text" placeholder="Email"></body></html>',
  ]),
  e("syn-ui-label-no-match", "form.html", "ui/placeholder-as-label", "slop", [
    '<html lang="en"><body><label for="other">Other</label><input id="email" placeholder="Email"></body></html>',
  ], { note: "a label for a different id does not name this input" }),
  e("syn-ui-label-ok-for", "form.html", "ui/placeholder-as-label", "clean", [
    '<html lang="en"><body><label for="email">Email</label><input id="email" type="email" placeholder="you@x.com"></body></html>',
  ]),
  e("syn-ui-label-ok-aria", "form.html", "ui/placeholder-as-label", "clean", [
    '<html lang="en"><body><input placeholder="Search" aria-label="Search"></body></html>',
  ]),
  e("syn-ui-label-ok-wrap", "form.html", "ui/placeholder-as-label", "clean", [
    '<html lang="en"><body><label>Name <input placeholder="Full name"></label></body></html>',
  ]),
  e("syn-ui-a11y-img-alt", "page.html", "ui/a11y-basics", "slop", [
    '<html lang="en"><body><img src="/a.png"></body></html>',
  ]),
  e("syn-ui-motion-all", "app.css", "ui/motion-perf", "slop", [
    ".card { transition: all 200ms ease; }",
  ]),
  e("syn-ui-motion-ok", "app.css", "ui/motion-perf", "clean", [
    ".card { transition: transform 150ms ease, opacity 150ms ease; }",
  ]),
  e("syn-ui-tok-hardcoded", "src/site.css", "ui/token-hardcoded", "slop", [
    ".card { color: #3b82f6; outline-color: var(--color-primary); }",
  ], { uiProject: UI_THEME, note: "literal next to a token reference still counts as hardcoded" }),
  e("syn-ui-tok-hardcoded-neg", "src/site.css", "ui/token-hardcoded", "clean", [
    ".card { color: #ff0000; }",
  ], { uiProject: UI_THEME, note: "no var() or token class reference means no hardcoded finding" }),
  e("syn-ui-tok-undeclared", "src/site.css", "ui/token-undeclared", "slop", [
    ".card { color: #ff0000; }",
  ], { uiProject: UI_THEME }),
  e("syn-ui-tok-undeclared-neg", "src/site.css", "ui/token-undeclared", "clean", [
    ".card { color: #3b82f6; }",
  ], { uiProject: UI_THEME, note: "palette color resolves against declared tokens" }),
  e("syn-ui-tok-scale-drift", "src/site.css", "ui/token-scale-drift", "slop", [
    ".card { padding: 13px; }",
  ], { uiProject: UI_THEME }),
  e("syn-ui-tok-scale-drift-neg", "src/site.css", "ui/token-scale-drift", "clean", [
    ".card { padding: 16px; }",
  ], { uiProject: UI_THEME, note: "16px is on the declared spacing scale" }),
  e("syn-ui-tok-broken-ref", "src/site.css", "ui/token-broken-ref", "slop", [
    ".card { color: var(--color-missing); }",
  ], { uiProject: UI_THEME }),
  e("syn-ui-tok-broken-ref-neg", "src/site.css", "ui/token-broken-ref", "clean", [
    ".card { color: var(--color-primary); }",
  ], { uiProject: UI_THEME, note: "declared custom property resolves" }),
  e("syn-ui-tok-class-undeclared", "page.html", "ui/token-undeclared", "slop", [
    '<div class="p-4 text-[#123456]">x</div>',
  ], { uiProject: UI_THEME, note: "arbitrary Tailwind color outside the palette" }),
  e("syn-ui-tok-class-neg", "page.html", "ui/token-undeclared", "clean", [
    '<div class="p-4 text-brand-500">x</div>',
  ], { uiProject: UI_THEME }),

  // ui/* taste catalog (advisory, deterministic visible-copy tells)
  e("syn-ui-cta-learn-more", "cta.html", "ui/vague-cta", "slop", [
    '<a href="/docs">Learn more</a>',
  ]),
  e("syn-ui-cta-ru", "cta.html", "ui/vague-cta", "slop", [
    '<button type="button">Подробнее</button>',
  ]),
  e("syn-ui-cta-object", "cta.html", "ui/vague-cta", "clean", [
    '<a href="/pricing">Learn more about pricing</a>',
  ], { note: "the object after the verb makes the CTA specific" }),
  e("syn-ui-cta-specific", "cta.html", "ui/vague-cta", "clean", [
    '<a href="/webhooks">Set up webhooks</a>',
  ]),
  e("syn-ui-ex-double", "copy.html", "ui/exclamation-density", "slop", [
    '<p>Deploy finished!</p><p>Share it now!</p>',
  ]),
  e("syn-ui-ex-multiline", "copy.html", "ui/exclamation-density", "slop", [
    '<section>',
    '  <p>Готово!</p>',
    '  <p>Запустите сегодня!</p>',
    '</section>',
  ]),
  e("syn-ui-ex-single", "copy.html", "ui/exclamation-density", "clean", [
    '<p>Deployment finished!</p><p>Share the release notes.</p>',
  ], { note: "one deliberate exclamation stays below the density gate" }),
  e("syn-ui-ex-script-ne", "copy.html", "ui/exclamation-density", "clean", [
    '<script>if (a != b) run()</script><p>Deployment finished.</p>',
  ], { note: "script operators are not visible copy" }),
  e("syn-ui-filler-simply", "copy.html", "ui/filler-words", "slop", [
    '<p>Simply add your API key.</p>',
  ]),
  e("syn-ui-filler-ru", "copy.html", "ui/filler-words", "slop", [
    '<p>просто нажмите кнопку</p>',
  ]),
  e("syn-ui-filler-concrete", "copy.html", "ui/filler-words", "clean", [
    '<p>Add your API key.</p>',
  ]),
  e("syn-ui-filler-just-quantity", "copy.html", "ui/filler-words", "clean", [
    '<p>Use just enough bandwidth for the stream.</p>',
  ], { note: "just as a quantity qualifier is not instruction filler" }),
  e("syn-ui-testimonial-life", "proof.html", "ui/testimonial-template", "slop", [
    '<blockquote>This product changed my life</blockquote>',
  ]),
  e("syn-ui-testimonial-ru", "proof.html", "ui/testimonial-template", "slop", [
    '<blockquote>Этот продукт изменил мою жизнь</blockquote>',
  ]),
  e("syn-ui-testimonial-specific", "proof.html", "ui/testimonial-template", "clean", [
    '<blockquote>After migrating, retry volume fell by 42%. — Ada, Platform Lead</blockquote>',
  ]),
  e("syn-ui-testimonial-discussion", "proof.html", "ui/testimonial-template", "clean", [
    '<p>The game changer discussion is quoted from the analyst report.</p>',
  ], { note: "bare noun discussion without the canned first-person template stays silent" }),
  e("syn-ui-stock-unsplash", "hero.html", "ui/generic-imagery", "slop", [
    '<img src="https://images.unsplash.com/photo-1" alt="hero">',
  ]),
  e("syn-ui-stock-pexels", "hero.html", "ui/generic-imagery", "slop", [
    '<img src="https://images.pexels.com/photos/1/hero.jpeg" alt="hero">',
  ]),
  e("syn-ui-stock-local", "hero.html", "ui/generic-imagery", "clean", [
    '<img src="/assets/hero-product.png" alt="hero">',
  ]),
  e("syn-ui-stock-comment", "hero.html", "ui/generic-imagery", "clean", [
    '<!-- stock example https://images.unsplash.com/x --><img src="/assets/hero.png" alt="hero">',
  ], { note: "URLs inside markup comments are not production asset references" }),
  e("syn-ui-emoji-h1", "heading.html", "ui/emoji-heading", "slop", [
    '<h1>Launch 🚀</h1>',
  ]),
  e("syn-ui-emoji-nested", "heading.html", "ui/emoji-heading", "slop", [
    '<h2><span>Release</span> notes ✨</h2>',
  ]),
  e("syn-ui-emoji-paragraph", "heading.html", "ui/emoji-heading", "clean", [
    '<p>Launch 🚀</p><h1>Release notes</h1>',
  ], { note: "emoji outside the heading text is outside this rule" }),
  e("syn-ui-emoji-clean", "heading.html", "ui/emoji-heading", "clean", [
    '<h1>Release notes</h1>',
  ]),

  // meta/*: agent-written prose artifacts (commit messages, PR templates, changelogs)
  e("syn-meta-co-this-commit", ".gitmessage", "meta/commit-opener", "slop", [
    "This commit adds a new frame parser for the vendor protocol.",
  ]),
  e("syn-meta-co-conventional", ".gitmessage", "meta/commit-opener", "clean", [
    "fix(parser): reject empty frames after vendor reconnect",
    "",
    "Zero-length payloads now map to EOF instead of retrying forever.",
  ]),
  e("syn-meta-co-this-change", "commit.template", "meta/commit-opener", "slop", [
    "This change refactors the retry budget computation.",
  ]),
  e("syn-meta-co-ru", ".gitmessage", "meta/commit-opener", "slop", [
    "Этот коммит добавляет обработку пустых фреймов.",
  ]),
  e("syn-meta-ai-density", "CHANGELOG.md", "meta/ai-signature", "slop", [
    "## 1.0.0",
    "- seamless integration with the vendor API",
    "- robust error handling throughout the stack",
    "- comprehensive test coverage for edge cases",
  ]),
  e("syn-meta-ai-single-word", "CHANGELOG.md", "meta/ai-signature", "clean", [
    "## 1.0.0",
    "- fix(parser): reject empty frames; parsing is now robust against reconnects",
  ], { note: "a single canonical word in human prose stays silent" }),
  e("syn-meta-ai-vocab-list", "CHANGELOG.md", "meta/ai-signature", "clean", [
    "## 1.0.0",
    "- new rule meta/ai-signature watches delve, pivotal, tapestry, intricate tokens",
  ], { note: "a term list on one line does not reach the density gate" }),
  e("syn-meta-ge-various", "CHANGELOG.md", "meta/generic-entry", "slop", [
    "## 1.0.0",
    "- various improvements and bug fixes",
  ]),
  e("syn-meta-ge-na", "CHANGELOG.md", "meta/generic-entry", "slop", [
    "## 1.0.0",
    "- N/A",
  ]),
  e("syn-meta-ge-bare-bullet", "CHANGELOG.md", "meta/generic-entry", "slop", [
    "## 1.0.0",
    "-",
  ]),
  e("syn-meta-ge-specific", "CHANGELOG.md", "meta/generic-entry", "clean", [
    "## 1.0.0",
    "- fix(parser): reject empty frames after vendor reconnect",
    "- feat(cli): add --meta flag for artifact lint",
  ]),
  e("syn-meta-ge-ru", "CHANGELOG.md", "meta/generic-entry", "slop", [
    "## 1.0.0",
    "- различные улучшения и исправления",
  ]),
  e("syn-meta-tp-bracket", ".github/pull_request_template.md", "meta/template-placeholder", "slop", [
    "## Summary",
    "[Describe your changes here]",
  ]),
  e("syn-meta-tp-tbd", ".gitlab/merge_request_templates/default.md", "meta/template-placeholder", "slop", [
    "## Description",
    "TBD",
  ]),
  e("syn-meta-tp-checkbox", ".github/pull_request_template.md", "meta/template-placeholder", "clean", [
    "## Checklist",
    "- [ ] `node skill/scripts/scan.mjs --self-test` passes",
    "- [ ] CHANGELOG.md updated under Unreleased",
  ], { note: "task-list checkboxes are not placeholders" }),
  e("syn-meta-emoji-bullet", ".gitmessage", "meta/emoji-bullet", "slop", [
    "- ✨ feat: shiny new parser",
  ]),
  e("syn-meta-emoji-content", ".gitmessage", "meta/emoji-bullet", "clean", [
    "fix(ui): keep the 🎉 easter egg on the release page",
  ], { note: "an emoji inside the message text is content, not a bullet marker" }),
  e("syn-meta-nonartifact", "docs/notes.md", "meta/commit-opener", "clean", [
    "This commit adds a comprehensive seamless robust overhaul.",
  ], { note: "arbitrary markdown is outside the meta path set" }),
]
