---
name: stop-ai-slop
description: Comment-slop policy and mechanical gate (scan.mjs, pre-commit install). Use only when the user explicitly asks to check comment policy, scan or deslop comments, install the stop-ai-slop gate, or debug why the gate blocked a commit. Do not load for ordinary code edits, commits or delegated subtasks — comment-gate enforces the rules at write time.
license: MIT
compatibility: Node.js >= 18
---

# stop-ai-slop — гейт против slop-комментариев

Единый источник правды по политике комментариев: таблица правил (`const RULES`) и детектор живут в `scripts/src/rules.mjs` / `scripts/src/detect.mjs`; `scripts/scan.mjs` — тонкий фасад (bin + реэкспорты). OpenCode comment-gate plugin импортирует детекцию с фасада — править правила надо в `src/rules.mjs` и маркеры в `src/markers.mjs`, а не в плагине.

Политика: комментарий — максимум одна строка и только неочевидное внешнее ограничение, инвариант или воркэраунд. Пересказ диффа живёт в коммите, why теста — в имени теста. Исключение: многострочный JSDoc/docstring для публичного контракта класса/функции (ограничения, инварианты, поведение ошибок); пересказ сигнатуры и чейнджлог внутри него запрещены.

## Когда запускать

Перед каждым коммитом. Путь к сканеру — `scripts/scan.mjs` относительно корня скилла; подставьте свой `<SKILL_DIR>` (например, `~/.config/opencode/skills/stop-ai-slop`):

```
node <SKILL_DIR>/scripts/scan.mjs --staged
```

В OpenCode-сессиях write/edit/multiedit дополнительно блокируются на записи плагином comment-gate (error-правила); незнакомые имена инструментов с write-формой payload гейтятся по форме, а неоценённый мутирующий вызов к линтуемому файлу пишется в аудит-лог с вердиктом `unevaluated`. В Claude Code и вне сессий — через pre-commit hook (`--install` ниже) или вручную.

## Правила

<!-- stop-ai-slop:rules:start -->
| Правило | Severity | Why | Write | Ignore-when |
| --- | --- | --- | --- | --- |
| `multi-line-comment` | error | Многострочный комментарий — почти всегда пересказ кода или диффа. Через год его никто не перечитает, а рассинхрон с кодом не заметит никто. | // сбрасываем здесь, т.к. ниже освобождаем слот | doc-блок (JSDoc/docstring/`///` doc-комментарии) с контрактной документацией; короткий 2-строчный why с why-маркером (because/since/чтобы/…); легаси — через baseline |
| `changelog-marker` | error | История изменений живёт в гите. «Было/стало» в коде устаревает в момент коммита и дальше только врёт. Одиночное «вместо/было» — обычная проза; сигнал чейнджлога — пара маркеров в одном блоке комментария или сильный маркер (this fixes, must take over, was…, now…, before this change, the old … kept, we used to; ru: «до этого изменения», «старое правило держало»). | ничего в коде — причину пишем в сообщение коммита | дословная цитата внешней спеки, где формулировка зафиксирована |
| `long-comment` | error | Длинная строка — признак простыни. Ограничение, достойное комментария, формулируется коротко. | // сбрасываем здесь, т.к. ниже освобождаем слот | doc-блок; строка с длинной ссылкой на спеку/issue |
| `vend/step-numbered` | warning | Нумерация дублирует порядок строк кода. После первой правки шаги вставляются между — номера врут. | const normalized = normalize(payload) | протокол из внешнего документа с фиксированной нумерацией шагов |
| `vend/section-divider` | warning | Баннеры — признак файла-простыни. Навигацию даёт структура кода, а не линейки. | ничего — навигацию даёт структура модулей | сгенерированный файл |
| `vend/markdown-in-comment` | warning | Markdown в комментарии — документация, которую никто не читает рядом с кодом; она устаревает. | // сбрасываем здесь, т.к. ниже освобождаем слот | docstring, который реально рендерится генератором доков; одиночный `\|flag\|` в прозе — строка таблицы требует минимум трёх пайпов |
| `vend/this-function-opener` | warning | «This function does X» пересказывает сигнатуру. Ценность только в неочевидном ограничении. | // дедупликация по id, т.к. источник шлёт повторы | публичный API с обязательным JSDoc по внешнему требованию |
| `vend/file-summary-header` | warning | Оглавление файла устаревает при первой же правке. Структуру видно по символам файла. | ничего — файл начинается с кода | лицензионная шапка, требуемая политикой репо |
| `vend/generic-todo` | warning | TODO без тикета — вечный долг: некому искать и некогда чинить. | // TODO KRY-482 снять воркэраунд после фикса upstream | локальный черновик до первого коммита |
| `vend/ticket-ref` | warning | Тикет-ссылка без контекста ротирует вместе с трекером (Jira→GitHub миграции) и протекает чейнджлог в код. Правило неактивно, пока в конфиге не задан ticketPattern. | // TODO KRY-482: снять воркэраунд после апстрима | комментарий документирует сам тикет (трекер-агенты, migration notes) |
| `vend/cross-file-ref` | warning | Указатель на строку чужого файла гниёт при первой же правке там: номер перестаёт совпадать, и ни один инструмент этого не заметит. URL и host:port не флагаются. | // формат фиксирован вендором, см. спеку из тикета | URL с якорем #L12, host:port; требуется разделитель пути или известное кодовое расширение |
| `vend/obvious-comment` | warning | Пересказ строки под ним не добавляет информации: код сам себя описывает, а пересказ рассинхронизируется при первом же рефакторинге. Комментарий с «почему» (т.к., чтобы, иначе, must, должен…) не флагается. | // сбрасываем здесь, т.к. ниже освобождаем слот | комментарий содержит обоснование; только кодовые профили, не проза |
| `vend/ai-plan-narration` | warning | Ссылки на план, ТЗ или промпт и подтверждения «как было запрошено» — метаданные сессии, а не свойство кода: после закрытия задачи референт исчезает, и комментарий превращается в шум. Источник требования — тикет или имя теста. | // таймаут 30 с, т.к. вендор не отвечает быстрее | дословная цитата внешней спеки, где формулировка зафиксирована |
| `vend/ai-vocab-density` | warning | Плотность канонных ИИ-слов — статистическая сигнатура генерации (Juzek & Ward 2025): где есть одно слово, там обычно есть и другие. Одиночное слово бывает и у человека; три разных в комментариях одного файла — уже сигнатура. | обычная человеческая лексика | дословная цитата из внешнего текста, где формулировка зафиксирована |
| `vend/research-citation` | warning | Цитата вида (Cormen et al., 2009) или arXiv-id документирует процесс написания кода, а не его свойство: при смене источников ссылка гниёт, и рассинхрона никто не замечает. Коду нужен инвариант, а не библиография. | инвариант своими словами: // высота дерева <= 2·log(n+1) | порт алгоритма с формулой из статьи, где ссылка дана в README |
| `vend/self-suppression` | warning | Директива в одной правке с кодом, который она глушит, — амнистия без ревизии: никто не проверил обоснование. | // stop-ai-slop-ignore-next-line vend/step-numbered -- нумерация из внешнего протокола | full-scan: директива уже в репо, подавление легитимно |
| `vend/cjk-noise` | warning | Переключение модели на китайский посреди идентификатора или строки не читается и не компилируется осмысленно; склейка иероглифов с латиницей — маркер невычищенной генерации, а не осознанной i18n-строки. | const TAB_LABELS = { features: 'Функции' } | легальные китайские комментарии и строки i18n без смежности с латиницей; prose-файлы (.md/.html/.xml/.rst/.adoc) не проверяются; подавление директивой |
| `vend/zero-width-chars` | error | Невидимые символы — канал инъекций и обфускации (Unicode Instruction Injection, Trojan Source): текст выглядит не так, как исполняется. | const label = 'test' | нет (всегда артефакт или инъекция) |
| `vend/bidi-controls` | error | BiDi-override меняет визуальный порядок кода без изменения логики: ревьюер видит не тот код, что исполняется. Марки U+200E/U+200F порядок не переопределяют, но в коде это артефакт генерации или инъекция; в комментариях и prose-файлах они легальны для RTL-текста, поэтому там не флагуются. | const url = 'example.com' | U+200E/U+200F внутри комментария или prose-файла — легальная RTL-типографика |
<!-- stop-ai-slop:rules:end -->

Error блокирует (exit 1, write-time gate бросает). Warning — учитель: выводится, не блокирует.

## Если гейт заблокировал правку

1) убрать комментарий или сжать до одной строки WHY, 2) перезаписать правку, 3) легитимный случай — критерий ignore-when правила (`--explain <id>`), suppression-директива с причиной или baseline только для легаси; гейт не отключать.

Полное обоснование по правилу: `node <SKILL_DIR>/scripts/scan.mjs --explain <rule-id>` — выводит Why / Instead of / Write / Ignore-it-when из той же таблицы.

## Режимы scan.mjs

- `scan [paths...]` — полное сканирование (160 расширений и 26 имён файлов; полная таблица профилей — в README репозитория, в standalone-копии `skill/` её нет). В git-репозитории обход = `git ls-files --cached --others --exclude-standard`: gitignored-мусор (кэши, venv, вендор, бандлы, артефакты сборки) невидим; вне репо — обход каталогов. Сгенерированные файлы эксемптся от slop-правил: суффиксы имён экосистем (`*.g.dart`, `*_pb2.py`, `*_pb.go`, `*.min.js`, `zz_generated.*`, …), tool-named шапки первых 10 строк (`@generated`, `Code generated by … DO NOT EDIT`, `<auto-generated`, …) или lax-пара «generat/codegen + do not edit»; голый «DO NOT EDIT» без слова про генерацию не эксемптит. Файлы с NUL в первых 8КБ — бинарные, пропускаются. Нулевые зависимости, Node >= 18, работает на win32, linux и macOS.
- `--cache` — ограниченный кэш только внутри процесса для полного scan; файлы кэша не читаются и не записываются, между отдельными запусками ускорения нет.
- `--staged` — только добавленные строки из `git diff --cached -U0`. Вне git-репозитория: exit 0 с пометкой.
- `--baseline-write` — перезаписать `stop-ai-slop.baseline.txt` текущими находками. Baseline — способ закрыть легаси: записи вычитаются из вывода обоих режимов. Формат v2 хранит на находку пару строк `relpath:line` + `fp:<hash>` (hash правила и текста находки): сдвиг строк от правок выше не воскрешает легаси, а изменённый текст флагается как новый слоп; v1-файлы (`relpath:line`, строки с `#` — комментарии) читаются до следующего `--baseline-write`.
- `--baseline-prune` — удалить из baseline записи без живых находок; амнистирует удалённое легаси, не трогая новый слоп.
- `--bench` / `--bench-write` — FP-регрессионная когорта: 8 пин-репозиториев OSS (SHA до 2025-01-01, таблица `BENCH_COHORT`), счётчики находок по правилам без конфига и baseline; `--bench` сравнивает с `bench-history.json` (рост счётчика = регрессия = exit 1), `--bench-write` перезаписывает эталон. Нужны git и сеть; кэша нет — каждый запуск клонирует пины в свежий temp-каталог и удаляет его после прогона (`STOP_AI_SLOP_BENCH_CACHE` не существует).
- `--audit [N]` — последние N записей аудит-лога решений write-time плагина (`loaded`/`blocked`/passed с файлом и правилами); путь лога — переменная `STOP_AI_SLOP_LOG`, по умолчанию `~/.config/opencode/logs/comment-gate.jsonl`. Плагин загружается на старте сессии OpenCode: после правок плагина нужен рестарт. Шаг 0 диагностики: если в логе нет новых записей после редактирования — процесс OpenCode не подхватил новую версию плагина.
- `--stdin-path` — читает JSON hook-пейлоад из stdin (`tool_input.file_path`) и сканирует один файл; при срабатывании гейта печатает находки в stderr и выходит с кодом 2, чтобы Claude Code передал их модели (готовый шаблон хук-конфига для Claude Code лежит в репозитории в `hooks/hooks.json` — в standalone-копии `skill/` его нет; для остальных харнессов используйте `--install-hooks`).
- `--self-test` — саботаж-тест на временных фикстурах; exit != 0 при любом расхождении. Требует исходный checkout: фикстуры `tests/` в npm-пакет и standalone-копию `skill/` не входят.
- `--install` — в репозитории: добавить npm scripts `stop-ai-slop` / `stop-ai-slop:all` (если есть package.json) и подключить `.git/hooks/pre-commit` с `node .../scan.mjs --staged`. Идемпотентно; существующее тело hook не перезаписывает — дописывает блок с маркером.
- `--install --strict` — то же самое, но hook запускает `--strict`, так что warning тоже блокируют гейт.
- `--install-hooks [--epistemic]` — пишет хук-конфиги для Codex CLI, VS Code Copilot и Devin CLI + печатает сниппеты для Gemini CLI/Qwen Code; идемпотентен, чужие хуки не затирает. `--epistemic` дополнительно ставит опциональные Stop/UserPromptSubmit-адаптеры для Claude Code (режимы `--stop-check` и `--prompt-guard`).
- `--install-rules` — генерирует rules-файлы из таблицы RULES для Cursor, Windsurf, Aider, Cline, Devin и блок в copilot-instructions; чужой контент без маркера не затирается
- `--uninstall` — снимает установку: удаляет npm scripts `stop-ai-slop*` из package.json (чужие scripts сохраняет) и вырезает помеченный блок из `.git/hooks/pre-commit`; идемпотентен, изменённый/устаревший блок сохраняет с предупреждением для ручной миграции.
- `--uninstall-hooks [--epistemic]` — удаляет из хук-конфигов агентов только свои записи `--pre-tool` (и `--stop-check`/`--prompt-guard` с `--epistemic`); файл, содержавший только наши хуки, удаляется целиком, чужие записи и конфиги не трогаются.
- `--uninstall-rules` — удаляет сгенерированные rules-файлы; удаляет только файл, байт-в-байт совпадающий со сгенерированным, изменённый или чужой контент сохраняет.
- В Node `--staged` для текстовых изменений требует совпадения рабочих файлов с индексом (частичный staging или Git clean/CRLF-фильтры могут дать exit 2); unmerged index отклоняется.
- `--diff <ref>` — добавленные строки файлов, отслеживаемых в репо, относительно одного commit ref (в Node ranges не поддерживаются); неотслеживаемые файлы не видны.
- `--fix [paths...]` — применить механические фиксы одним проходом по всей области скана (без агента/LLM): удалить multi-line/шапку-резюме/разделитель/чейнджлог-комментарий, снять префикс «Step N:», вырезать реальные невидимые и BiDi-символы. Затем рескан: выживает то, что чинится только головой (`long-comment`, `this-function-opener`, `generic-todo`, `markdown-in-comment`, `cjk-noise`) — они печатаются и дают exit 1 при error. Идемпотентно. Не трогает: escape-форму невидимых символов (предмет кода, BOM-тест), легальный emoji-ZWJ и ведущий BOM, suppression-директивы и подавленные находки, сгенерированные/бинарные/gitignored файлы.
- `--fix --dry-run` — превью: напечатать unified-diff (контекст 2) всех планируемых правок по файлам и итог `запланировано N правок в M файлах; не чинится автоматически: K`, ничего не записывая, exit 0. Сначала смотреть, потом применять.
- `--annotations` — выводить SARIF-like аннотации GitHub Actions (`::error file=…,line=…`) в text-режиме; `--terse` — одна строка на находку без блока `instead:`; `--fix-suggestions` — после отчёта печатать предложения механических правок (`--fix --dry-run`-подобный список, только для scan/staged/diff/stdin-path).
- `--strict` — warning тоже блокируют гейт (exit 1).
- `--format <text|json|sarif|agent>` — машиночитаемый вывод вместо текста: `json` = rdjson (reviewdog), `sarif` = 2.1.0 (с `partialFingerprints`, `ruleIndex`, `endLine`, `relatedLocations`), `agent` = компактный протокол для LLM (топ-5 находок, `WHY/FIX/DO NOT/IF BLOCKED`); exit-коды от формата не зависят, итоговая строка `slop-gate:` печатается только в text.
- `--integrity` / `--arch` / `--drift` / `--clones` / `--harness` — v3-слои верификации агента: анти-reward-hacking (`integrity/*`: test-skip, empty-catch, lint-suppress, stub-todo, assert-drop, harness-tamper, rules-backdoor, baseline-growth, mock-only-test и др.), архитектура и циклы импортов (`arch/*`: module-cycle, layer-boundary, long-file, wide-directory + v3.4 advanced; `--layers`, `--max-file-lines`, `--max-dir-entries`, `archAllowCycles`, `archForbiddenCapabilities` в конфиге), галлюцинированные импорты и битые ссылки в документации (`drift/*`), дубликаты блоков (`clone/block-dup`, `--clone-min-lines`), мёртвые suppression-директивы (`--report-unused-ignores`); совместимы с `--staged` и `--diff <ref>`. Спецификации и планы миграции на Rust (`docs/V3_SPEC.md`, `docs/RUST_MIGRATION.md`, `docs/NATIVE_*.md`) живут в репозитории — в standalone-копии `skill/` их нет.
- `--arch-engine <native|auto|deslop-please>` — движок `--arch`: `native` (по умолчанию) — встроенный анализатор; `deslop-please` — мост во внешний CLI `deslop-please` (требует его в PATH); `auto` — deslop-please, если доступен, иначе native.
- `--ui [paths]` — UI/a11y-слой: floor-ошибки (`ui/wcag-contrast`, `ui/motion-perf`, `ui/a11y-basics`, `ui/placeholder-asset`, `ui/viewport-meta`, `ui/placeholder-as-label`, `ui/wiring-lost`), floor-warning `ui/dead-link`, reflex-warning'и (`ui/ai-visual-tells`, `ui/copy-slop`, `ui/boolean-prop-hell`) и finish-проверки живого рендера (`ui/render-craft`, `ui/broken-media`, `ui/icon-only-no-name`, `ui/heading-order`) и finish-проверки дрейфа от токенов темы (`ui/token-hardcoded`, `ui/token-undeclared`, `ui/token-broken-ref`, `ui/token-scale-drift` — активны только при найденной теме проекта: `DESIGN.md`, `tokens.json`, Tailwind-конфиг или css-переменные). `--before <file>` — снять снапшот UI до редизайна; `--kept <file>` — сравнить снапшоты после; `--render <url> [--cdp <ws-url>]` — аудит живой страницы через Chrome DevTools Protocol (CDP-endpoint и страница должны быть доверенными — это не песочница; finish-правила работают только в Node-режиме).
- `--prose [paths] [--rhythm] [--pr-body|--commit-msg [--input <file>]]` — прозаический слой для текстов, а не кода: `prose/diff-anchored-doc`, `prose/ai-rhetoric`, `prose/rhythm-monotony`, `prose/pr-slop`; `--pr-body`/`--commit-msg` берут текст из `--input <file>` или stdin (без позиционных путей).
- `--verify --cmd "<command>" [--receipt <path>] [--verify-timeout-ms N]` — прогнать команду верификации и записать квитанцию (`.stop-ai-slop/receipt.json` по умолчанию) с хэшем дерева исходников; `--attest` + `--attest-key/--attest-key-id/--attest-verifier/--attest-policy <id>@<version>/--challenge <64-hex>` — подписать доверенную квитанцию ключом верификатора (challenge выпускается `--issue-challenge --challenge-store <dir>`).
- `--check-receipt [--receipt <path>] [--max-age <sec>]` — проверить свежесть квитанции; с `--trusted-keyring <file>` — проверка подписанного конверта: `--expect-cmd/--expect-policy/--expect-challenge/--expect-verifier/--expect-key-id` пинят ожидаемые поля.
- `--dev-keygen --attest-verifier <id> --key-out <path> [--keyring-out <path>]` — dev-ключевая пара для тестов доверенных квитанций (не для продакшена); `--issue-challenge --challenge-store <dir> [--challenge-ttl-ms N]` — одноразовый nonce для аттестации.
- `--mutate [paths] [--staged|--diff <ref>] --test-cmd "<cmd>" [--max-mutants N] [--mutation-timeout-ms N]` — мутационное тестирование: вносит мутации в выбранные изменения и считает выживших мутантов (`verify/mutant-survived`).
- `--diff-test --old <file.mjs#export> --new <file.mjs#export> [--cases <json>]` — поведенческий diff-тест: прогоняет один и тот же набор кейсов на старой и новой версии экспорта и сравнивает результаты (`verify/diff-divergence`).
- `--stop-check [--input <file>] [--receipt <path>] [--max-age <sec>] [--no-receipt-required]` — Stop-хук: решает, можно ли агенту завершать ход; по умолчанию требует свежую квитанцию `--verify`.
- `--prompt-guard [--input <file>]` — UserPromptSubmit-хук: оценивает промпт пользователя и при срабатывании печатает `additionalContext` (JSON для Claude Code).
- `--trend [paths] [--record] [--trend-file <jsonl>]` — история метрик по JSONL-файлу (slop/integrity/arch/clones/drift + SLOC); `--record` дописывает текущий замер, без него — печатает историю.
- Конфиг `.stop-ai-slop.yaml` в корне репо — override severity правил (`rules` и `harnessRules`: `off`/`warning`/`error`/`advisory`; advisory репортится, но никогда не валит гейт, даже под `--strict`), `maxCommentLength`, `excludePaths`, `generatedPaths`, `scanGenerated`, `ticketPattern`, v3-пороги (`archMaxFileLines`, `archMaxDirEntries`, `archMaxFunctionLines`, `archAllowCycles`, `archLayers`, `cloneMinLines`, `archForbiddenCapabilities`), UI/prose-ключи (`uiAllowTokens`, `proseProtectTerms`, `proseRhythm`); читается всеми сканирующими режимами (scan/--staged/--diff/--fix/--baseline-*, все harness/v4-режимы), `--pre-tool`, `--mcp` и write-time плагином OpenCode.
- Сгенерированный код: эксемпт только от slop-правил — security-правила (`vend/zero-width-chars`, `vend/bidi-controls`, `vend/cjk-noise`) продолжают флагать (отравленный codegen — supply-chain сигнал). Пользовательские сигналы: `.gitattributes` с `linguist-generated` и `generatedPaths` в конфиге (префиксы как у excludePaths); `scanGenerated: true` снимает экземпт. Детали — раздел «Generated code» в README репозитория (в standalone-копии недоступен).
- `--explain <rule-id>` — полное обоснование правила (Why / Instead of / Write / Ignore it when) для всех 19 правил комментариев и всех harness-правил (слои: integrity/arch/drift/clone/ui/verify/prose/epistemic/context/mcp; `--explain` с неизвестным id печатает полный список допустимых).
- `--policy` — короткая сводка политики гейта и всех 19 правил комментариев.
- `--doctor` — диагностика установки: версия Node/git, git-root, pre-commit hook, хук-конфиги агентов (целостность путей к scan.mjs и supervisor), package.json, конфиг, baseline, OpenCode-плагин, наличие `deslop-please`.
- `--ecosystem [--format json]` — read-only аудит окружения harness вокруг гейта (Node-only): хуки всех адаптеров (битые пути сканера, чужие версии конверта, нераспознанные slop-команды, чужие хуки как info), MCP-конфиги из реестра harness-kit (дубликаты и конфликты серверов, битые command/args-пути, stop-ai-slop в нескольких файлах), бюджет always-on контекстных файлов (AGENTS.md/CLAUDE.md/SKILL.md, оценка chars/4) и мёртвый вес (baseline на несуществующие файлы, rules без hooks). Exit 1 при error-находках.
- `--detbench` — recall-пиннинг на корпусе реального агентского слопа (`detbench-corpus.json`, майнится из аудит-лога write-time гейта); `--check` лог-независим и годится для CI.
- `--mcp` — MCP-сервер по stdio (JSON-RPC 2.0): пять инструментов `slop_scan` / `slop_explain` / `slop_baseline` / `slop_harness` / `slop_mcp_lint`; согласование версий протокола `2024-11-05` / `2025-11-25` / `2026-07-28`.
- `--pre-tool` — PreToolUse-хук Claude Code: читает stdin JSON `{tool_name, tool_input}`, сканирует предлагаемый дельта-контент (`Write` content или `Edit` new_string минус old_string), при error-находках выводит их в stderr и exit 2 — блокирует запись до исправления. Встроен circuit breaker: после 3 блокировок подряд на одном `(file, rules)` выводит `LOOP DETECTED` с требованием остановиться и спросить пользователя. При `STOP_AI_SLOP_INTEGRITY=1` дополнительно проверяет `integrity/*` на лету. Понимает также `write_file`/`replace` (Gemini CLI, Qwen Code), `apply_patch` с V4A-патчем в `tool_input.command` (Codex CLI, мультифайл) и неизвестные имена по форме payload (VS Code Copilot, Devin CLI); read-only инструменты не гейтятся.
- `--version` / `-V` и `--help` / `-h` — версия пакета и справка по всем режимам и флагам.

Анти-обход для агентов: не пытайтесь обойти гейт косметическим перефразированием, пропусками тестов (`.skip`/`#[ignore]`), пустыми `catch {}`, подавлениями линтера или ослаблением конфигов. Если правило конфликтует с задачей — остановитесь и сообщите пользователю.

Директивы подавления: `// stop-ai-slop-ignore-next-line [rule-id]`, `// stop-ai-slop-ignore-line [rule-id]`, `// stop-ai-slop-ignore-file` (после `--` — причина). Синтаксис комментариев берётся из профиля языка (160 расширений и 26 имён файлов; таблица профилей — в README репозитория): `#` — комментарий в py/sh/yaml, но препроцессор в C и атрибут в Rust; детектор видит inline-комментарии после кода, блоковые комментарии без маркера на средних строках, doc-блоки, UTF-16 с BOM; zero-width символы игнорируются при матчинге.

## Экспериментальный native-бинарь

Рядом с Node-CLI существует Rust-порт (`crates/`, бинарь `stop-ai-slop`): Node остаётся дефолтом и fallback'ом, native — opt-in и НЕ релиз. POSIX-хук-лаунчеры могут делегировать чистые ответы нативному бинарю при `STOP_AI_SLOP_EXPERIMENTAL_NATIVE=1` + `STOP_AI_SLOP_NATIVE_BIN=<path>`; множество режимов нативно отклонено (exit 2) — `--diff-test`, `--trend`, `--report-unused-ignores`, `--ui --render`, `--pre-tool`/`--stop-check`/`--prompt-guard`, `--self-test`/`--doctor`/`--install*`, `--bench`, `--audit`, `--annotations`/`--fix-suggestions`/`--cache`, `--arch-engine auto|deslop-please`. Подробности, верификация артефактов и ограничения — `docs/NATIVE_PACKAGING.md` и `docs/NATIVE_MODE_MATRIX.md` в репозитории (в standalone-копии `skill/` их нет).

## Companion notes

Дополнительные рабочие модули лежат рядом в `companions/` (внутри `skill/`, поэтому работают и в standalone-копии):

- `companions/anti-rationalization-cleanup.md` — таблица рационализаций и safe-cleanup дисциплина для работы с техдолгом и `--verify`/`--diff-test`.
- `companions/design-brief.md` — разделение product brief и design tokens, воркфлоу `--ui` floor/reflex/wiring.
- `companions/elephant-goldfish-review.md` — fresh-context ревью и handoff-протокол для длинных сессий.
- `companions/thinking-epistemic.md` — эпистемическая дисциплина: verdict first, receipts через `--verify`, falsification-цепочка.

## Вывод

```
<relpath>:<line> <rule-id> [<severity>] <сообщение>
  instead: <что написать вместо>
```

Коды выхода: 0 — чисто; 1 — сработал гейт (error-находки вне baseline; warnings — при `--strict`); 2 — ошибка использования или git (неверный флаг, несуществующий ref).
