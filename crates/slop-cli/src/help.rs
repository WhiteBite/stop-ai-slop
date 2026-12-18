//! Native --help output; generated sections read the lexer/refusal tables so the two never drift.

use crate::cli_lex;
use crate::UNSUPPORTED_FLAGS;
use slop_format::Language;

fn flag_supported(flag: &str) -> bool {
    !UNSUPPORTED_FLAGS.contains(&flag)
}

fn expansion_supported(expand: &[&str]) -> bool {
    expand.iter().all(|f| flag_supported(f))
}

// Rows follow Node renderSubcommandHelp; expansions hitting refused flags are filtered out.
fn render_subcommands(lang: Language) -> Vec<String> {
    let mut rows: Vec<String> = Vec::new();
    for (name, spec) in cli_lex::subcommand_table() {
        let bare = spec.expand.filter(|exp| expansion_supported(exp));
        let actions: Vec<&str> = spec
            .actions
            .iter()
            .filter(|(_, a)| expansion_supported(a.expand))
            .map(|(n, _)| *n)
            .collect();
        let mut flags: Vec<&str> = Vec::new();
        if let Some(expand) = bare {
            for flag in expand {
                flags.push(flag);
            }
        }
        for (_, action) in spec
            .actions
            .iter()
            .filter(|(_, a)| expansion_supported(a.expand))
        {
            for flag in action.expand {
                if !flags.contains(flag) {
                    flags.push(flag);
                }
            }
        }
        if flags.is_empty() {
            continue;
        }
        let usage = if actions.is_empty() {
            (*name).to_owned()
        } else if bare.is_some() {
            format!("{name} [{}]", actions.join("|"))
        } else {
            format!("{name} <{}>", actions.join("|"))
        };
        rows.push(format!("  {usage:<38} {}", flags.join(" ")));
    }
    let (header, note) = match lang {
        Language::En => (
            "Canonical subcommands (native subset; flag forms are permanent aliases — one execution path):",
            "  a same-named existing file/directory shadows the subcommand and stays a positional path",
        ),
        Language::Ru => (
            "Канонические подкоманды (native-подмножество; флаговые формы — постоянные алиасы, единый путь исполнения):",
            "  существующий файл/каталог с тем же именем перекрывает подкоманду и остаётся позиционным путём",
        ),
    };
    let mut out = vec![String::new(), header.to_owned()];
    out.extend(rows);
    out.push(note.to_owned());
    out
}

fn not_ported_line(lang: Language) -> String {
    let flags = UNSUPPORTED_FLAGS.join(" ");
    match lang {
        Language::En => format!("Not ported to native (use the Node CLI): {flags}"),
        Language::Ru => format!("Не портировано в native (используйте Node CLI): {flags}"),
    }
}

const BODY_EN: &[&str] = &[
    "slop-gate — comment-slop gate (native binary; a subset of the Node CLI — docs/NATIVE_MODE_MATRIX.md)",
    "",
    "Scan and gate:",
    "  scan [paths...]     scan files (the current directory by default)",
    "  --fix [paths...]    apply mechanical fixes (delete/shrink slop comments)",
    "  --fix --dry-run     print a unified diff of planned fixes, change nothing",
    "  --staged            lines added in git diff --cached",
    "  --diff <ref>        lines added relative to ref",
    "",
    "Agent-First Harness (v3 layers):",
    "  --integrity         anti-reward-hacking (test-skip, empty-catch, lint-suppress, stub-todo, assert-drop, harness-tamper)",
    "  --arch [paths...]   architecture: import cycles (Tarjan SCC), layer boundaries, SLOC file limit, wide directories; native engine only",
    "  --drift [paths...]  hallucinated/unresolved imports + broken paths/scripts in AGENTS.md/CLAUDE.md/SKILL.md/docs/*.md",
    "  --clones [paths...] duplicated block detector (copy-paste reuse hints, clone/block-dup)",
    "  --ui [paths...]     Layer 6 UI slop & craft gate (WCAG contrast, a11y, motion, AI tells, --before/--kept lock, --render <url> over plaintext CDP)",
    "  --prose [paths...]  Layer 7 EN+RU prose gate (diff-anchored docs, AI rhetoric, --pr-body/--commit-msg; --rhythm needs the node-deflate build feature)",
    "  --verify --cmd <c>  run a command and write a receipt; --verify-timeout-ms sets the deadline, --check-receipt checks drift",
    "  --mutate --test-cmd mutation testing in separate copies; --mutation-timeout-ms sets the deadline",
    "  --report-unused-ignores  stale stop-ai-slop-ignore-* / eslint-disable / @ts-ignore directives",
    "  --harness [paths..] run the core layers together (comments + integrity + arch + drift + clones)",
    "",
    "Baseline (legacy):",
    "  --baseline-write    record current findings into the baseline; an existing file requires --force, preview with --dry-run, update explicit paths with --merge; no --import",
    "  --baseline-prune    drop baseline entries with no live finding",
    "",
    "DetBench (recall regressions):",
    "  --detbench         run the corpus of real blocked agent comments (detbench-corpus.json); a miss = exit 1",
    "",
    "Install:",
    "  --install           npm scripts + pre-commit/commit-msg hooks into the repository root; --allow-local-paths permits a local path, --hook-failure <open|closed>",
    "  --install-hooks     native OpenCode plugin + Claude PreToolUse/Stop entries (--epistemic); other agent surfaces are Node-only",
    "  --uninstall         remove stop-ai-slop npm scripts and the pre-commit/commit-msg blocks",
    "  --uninstall-hooks   remove owned stop-ai-slop entries from agent hook configs",
    "  rules generation/removal is Node-only: install rules and uninstall rules exit 2 with a dedicated error",
    "",
    "Agents:",
    "  --mcp               MCP server (JSON-RPC 2.0 over stdio); bare invocation only",
    "  --stdin-path        PostToolUse hook: scans the file path from stdin JSON",
    "",
    "Diagnostics:",
    "  --explain <rule-id> rule rationale",
    "  --policy            the comment policy + a summary of every rule (for an agent SessionStart hook)",
    "  --doctor            environment diagnostics: native binary, git, hooks, config, baseline",
    "",
    "Flags: --strict (warnings also block), --annotations (::error/::warning GitHub Actions workflow commands in text output), --format <text|json|sarif|agent> (output format), --lang <ru|en> (message language), --version/-V, --help/-h",
    "       --max-file-lines <N>, --max-dir-entries <N>, --max-function-lines <N>, --layers <json|file>, --arch-engine native (the only accepted value), --clone-min-lines <N>",
    "       --fix-suggestions  after the normal output of scan/--staged/--diff/--stdin-path, print one fix-suggestions: <JSON array of the edits --fix would apply> line; with --format json/sarif the line goes to stderr",
    "Exit codes: 0 — clean; 1 — gate fired; 2 — usage or git error",
];

const BODY_RU: &[&str] = &[
    "slop-gate — гейт против slop-комментариев (native-бинарь; подмножество Node CLI — docs/NATIVE_MODE_MATRIX.md)",
    "",
    "Скан и гейт:",
    "  scan [paths...]     сканировать файлы (по умолчанию текущий каталог)",
    "  --fix [paths...]    применить механические фиксы (удаление/сжатие slop-комментариев)",
    "  --fix --dry-run     показать unified-diff планируемых правок, ничего не меняя",
    "  --staged            добавленные строки из git diff --cached",
    "  --diff <ref>        добавленные строки относительно ref",
    "",
    "Agent-First Harness (v3 слои):",
    "  --integrity         анти-reward-hacking (test-skip, empty-catch, lint-suppress, stub-todo, assert-drop, harness-tamper)",
    "  --arch [paths...]   архитектура: циклы импортов (Tarjan SCC), границы слоёв, SLOC-лимит, широкие каталоги; только native-движок",
    "  --drift [paths...]  галлюцинированные импорты + битые пути/скрипты в AGENTS.md/CLAUDE.md/SKILL.md/docs/*.md",
    "  --clones [paths...] детектор дубликатов блоков (копипаста вместо переиспользования, clone/block-dup)",
    "  --ui [paths...]     Layer 6 UI-гейт (WCAG-контраст, a11y, motion, AI-штампы, --before/--kept lock, --render <url> по plaintext CDP)",
    "  --prose [paths...]  Layer 7 проза EN+RU (diff-anchored docs, AI-риторика/канцелярит, --pr-body/--commit-msg; --rhythm требует сборочную feature node-deflate)",
    "  --verify --cmd <c>  проверка команды и квитанция; --verify-timeout-ms задаёт тайм-аут, --check-receipt проверяет актуальность",
    "  --mutate --test-cmd мутационное тестирование в отдельных копиях; --mutation-timeout-ms задаёт тайм-аут",
    "  --report-unused-ignores  протухшие директивы stop-ai-slop-ignore-* / eslint-disable / @ts-ignore",
    "  --harness [paths..] запустить core-слои (comments + integrity + arch + drift + clones) единым проходом",
    "",
    "Baseline (легаси):",
    "  --baseline-write    записать текущие находки в baseline; существующий файл требует --force, предпросмотр — --dry-run, точечное обновление путей — --merge; без --import",
    "  --baseline-prune    удалить из baseline записи без живых находок",
    "",
    "DetBench (recall-регрессии):",
    "  --detbench         прогон корпуса реальных заблокированных agent-комментариев (detbench-corpus.json); промах = exit 1",
    "",
    "Установка:",
    "  --install           npm scripts + pre-commit/commit-msg hooks в корне репо; --allow-local-paths разрешает локальный путь, --hook-failure <open|closed>",
    "  --install-hooks     native-плагин OpenCode + Claude PreToolUse/Stop (--epistemic); прочие агентские поверхности — только в Node",
    "  --uninstall         удалить npm scripts и pre-commit/commit-msg блоки stop-ai-slop",
    "  --uninstall-hooks   удалить собственные записи stop-ai-slop из hook-конфигов агентов",
    "  генерация/удаление rules — только в Node: install rules и uninstall rules завершаются exit 2 с выделенной ошибкой",
    "",
    "Агенты:",
    "  --mcp               MCP-сервер (JSON-RPC 2.0 по stdio); только голый вызов без других аргументов",
    "  --stdin-path        PostToolUse-хук: сканирует путь к файлу из JSON в stdin",
    "",
    "Диагностика:",
    "  --explain <rule-id> обоснование правила",
    "  --policy            политика комментариев + сводка всех правил (для SessionStart-хука агента)",
    "  --doctor            диагностика окружения: native-бинарь, git, хуки, конфиг, baseline",
    "",
    "Флаги: --strict (warning тоже блокируют), --annotations (::error/::warning workflow-команды GitHub Actions в text-выводе), --format <text|json|sarif|agent> (формат вывода), --lang <ru|en> (язык сообщений), --version/-V, --help/-h",
    "       --max-file-lines <N>, --max-dir-entries <N>, --max-function-lines <N>, --layers <json|file>, --arch-engine native (единственное принимаемое значение), --clone-min-lines <N>",
    "       --fix-suggestions  после обычного вывода режимов scan/--staged/--diff/--stdin-path печатает строку fix-suggestions: <JSON-массив правок, которые применил бы --fix>; при --format json/sarif строка уходит в stderr",
    "Коды выхода: 0 — чисто; 1 — гейт сработал; 2 — ошибка использования или git",
];

pub fn render(lang: Language) -> String {
    let body = match lang {
        Language::En => BODY_EN,
        Language::Ru => BODY_RU,
    };
    let mut lines: Vec<String> = body.iter().map(|s| (*s).to_owned()).collect();
    lines.push(not_ported_line(lang));
    lines.extend(render_subcommands(lang));
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn subcommand_rows_drop_refused_modes() {
        let text = render(Language::En);
        for dropped in ["bench", "ecosystem", "audit", "self-test", "stop-check"] {
            assert!(
                !text.lines().any(|l| l.starts_with(&format!("  {dropped}"))),
                "row for refused mode {dropped} must not render"
            );
        }
        assert!(
            text.lines().any(|l| l.starts_with("  help ")),
            "help row renders"
        );
        assert!(
            text.lines()
                .any(|l| l.starts_with("  hook <stdin-path|pre-commit|commit-msg>")),
            "hook actions filtered"
        );
        assert!(text.contains("--verify"), "implemented modes advertised");
        assert!(
            text.contains("--ecosystem"),
            "refused flags listed as not ported"
        );
    }

    #[test]
    fn russian_render() {
        let text = render(Language::Ru);
        assert!(text.contains("Скан и гейт:"));
        assert!(text.contains("Канонические подкоманды"));
    }
}
