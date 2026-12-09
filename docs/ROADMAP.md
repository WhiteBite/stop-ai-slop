# Roadmap `stop-ai-slop` (v3.1 → v4.0)

План развития `stop-ai-slop` от текущего состояния ветки v3 (слои L1–L4b + `--format agent` + circuit breaker + Golden Differential Oracle + `--cache`) до полного кросс-дисциплинарного харнесса верификации AI-агентов: **код, безопасность агентских конфигов, архитектура, дизайн/UI, тексты/PR, мутационная проверка тестов и эпистемика мышления**.

Связанные документы: `docs/V3_SPEC.md`, `docs/RUST_MIGRATION.md`, `docs/TECH_DEBT.md`.

> **Стратегическое перекрытие (2026-05):** `docs/STRATEGY.md` обязателен там, где
> этот план с ним конфликтует. Две поправки действуют на весь документ: Rust —
> целевой рантайм, а Node — legacy-реализация (не опциональный эксперимент), и
> действует заморозка расширения — фазы ниже с новыми правилами, слоями и
> адаптерами заморожены как исследовательская карта, а не как обязательства.
> Экспериментальные/lab-поверхности не являются блокерами релиза.

> Этот документ — карта исследовательских идей и исторический план, а не
> подтверждение релиза или совместимости с исходными проектами. Численные
> утверждения и атрибуции в таблицах ниже требуют отдельной проверки по
> первоисточникам. Фактический статус и критерии приёмки — в `docs/BACKLOG.md`,
> ограничения — в `docs/V4_REMAINING.md`, выборочные привязки к коду и тестам —
> в `docs/REFERENCE_AUDIT.md`.

---

## 0. Фильтр отбора и методика ресерча

### 0.1. Anti-Bloat Policy (три слоя строгости)

Исследование экосистемы 2025–2026 годов дало два жёстких инженерных урока:
- В [`mgiovani/stopslop` PR #55](https://github.com/mgiovani/stopslop/pull/55) авторы сообщили precision при условном соотношении классов 1:1: `0.47` для SLOP037 («переизобретённый stdlib») и `0.23` для SLOP039 (pass-through wrapper). Это результаты двух конкретных правил на выбранном Python-корпусе, а не универсальная оценка качества кода; см. оговорки в `docs/REFERENCE_AUDIT.md`.
- Авторы [`shadcn-ui/lint`](https://github.com/shadcn-ui/lint) сообщают о более чем 150 **прогонах задач**, почти всегда сходившихся после одного раунда исправления, и о снижении **стоимости исправления** на 10–48% в ограниченном сравнении с одними правилами. Это не доказательство экономии токенов и не гарантия для других проектов; методика и границы — в `docs/REFERENCE_AUDIT.md`.

Поэтому каждая фича проходит сортировку по трём слоям:

1. **Детерминированный CLI-движок (`stop-ai-slop`)** — ноль LLM, ноль сети, ноль токенов, exit `0/1/2`. Порог допуска в `error`: измеренный precision `>= 95%` на реальном человеческом корпусе + regression test for silence («чистая» кодовая база даёт `0` находок). Всё, что ниже `95%`, живёт как `warning` или opt-in.
2. **Механические хуки и квитанции (`--pre-tool`, `--stop-check`, `--verify`, `--mutate`)** — проверяют наблюдаемые факты сессии (запускались ли тесты после последней правки, убивают ли тесты мутантов в диффе, не подменены ли конфиги агента).
3. **Модульные скиллы (`skill/`)** — когнитивные, спецификационные и дизайн-критические протоколы (Elephant–Goldfish fresh-context review, анти-подхалимство, `grill-me`, кураторство вкуса), где нужно рассуждение LLM, но выход всё равно закрыт механическим гейтом.

### 0.2. Как искать сильные репы без «туннельного зрения по слову slop»

Самые сильные инженерные проекты 2025–2026 годов (например, `google/elephant-goldfish-model`, `obra/superpowers`, `nbn07/proctor`, `shadcn-ui/lint`, `mattpocock/skills`, `multica-ai/andrej-karpathy-skills`) **вообще не содержат слова `slop` в названии**. При последующих волнах ресерча искать по четырём каналам:
1. **По симптомам и механизмам, а не по жаргону:** `spec-driven`, `fresh-context reviewer`, `exam proctor`, `reward hacking`, `diff mutation testing`, `rules file backdoor`, `instruction-file poisoning`, `design-system linter`, `surgical changes`, `anti-rationalization`, `context degradation`, `harness engineering`.
2. **По живым индексам и рейтингам:** [`ai-boost/awesome-harness-engineering`](https://github.com/ai-boost/awesome-harness-engineering), [`walkinglabs/awesome-harness-engineering`](https://github.com/walkinglabs/awesome-harness-engineering), [`walkinglabs/learn-harness-engineering`](https://github.com/walkinglabs/learn-harness-engineering), [`ravsau/awesome-ai-slop-removal`](https://github.com/ravsau/awesome-ai-slop-removal), [`zhuyansen/awesome-humanizer-skills`](https://github.com/zhuyansen/awesome-humanizer-skills), реестры `skills.sh` / `skillsmd.dev`.
3. **По графу «Inspired by» / «Related work» в README первоисточников:** один README [`Nutlope/hallmark`](https://github.com/nutlope/hallmark) выводит на `nexu-io/open-design`, `emilkowalski/skills`, `vercel-labs/web-interface-guidelines`; один README [`nbn07/proctor`](https://github.com/nbn07/proctor) — на `ImpossibleBench`, `GSO HackDetector`, `dotnet-slopwatch`.
4. **Читать сам репозиторий (README, `git log`, `scripts/`), а не пересказы в блогах** — блоги отстают на мажорные версии (например, в обзорах у `Hallmark` упоминались 20 тем v1.1, тогда как живой v2.0 уже содержит 50 тем, `sloplint --before/--kept` и CDP-рендер).

### 0.3. Стратегия порядка: почему сначала `v3.1 → v3.4` на Node, а Rust — в `v4.0`

1. **Не портировать движущуюся мишень.** Правила `v3.1–v3.4` сначала нужно откалибровать на реальных репо (Silence Benchmark, отсев FP) и заморозить в Золотом Оракуле (`tests/oracle/v2-oracle.json`). После этого порт на Rust становится механической трансляцией с 100% дифференциальным оракулом (`gen-oracle.mjs --diff-bin`), а не двойной разработкой.
2. **Zero-dep Node остаётся эталонным fallback навсегда.** По плану `docs/RUST_MIGRATION.md` (M4) `skill/scripts/scan.mjs` остаётся постоянным fallback для платформ без предсобранного бинарника и для `npx stop-ai-slop` — ни одна строка кода `v3.1–v3.4` не уходит в мусор.
3. **Большинство фич `v3.1–v3.4` не упираются в CPU.** `--verify`, `--mutate`, `--diff-test`, `--stop-check`, `--prompt-guard`, `--ui --render`, `--prose` и `rules-backdoor` ограничены скоростью тестов/I/O; часть уже достаточно быстра для интерактивных хуков, но фактическая latency зависит от размера репозитория и платформы (замеры: `docs/REMAINING_WORK.md`, PERF-01).
4. **Rust даёт кратный выигрыш именно в `v4.0`:** целевой холодный старт хуков `< 10 ms` на поддерживаемых платформах при типовом diff (требует отдельного cold-start benchmark matrix — пока не подтверждён как общий факт) и Layer 5 Deep Type Graph (`tree-sitter` + `oxc_resolver` + `rayon`) — многоязычный AST для TS/JS/Python/Go/Rust/Kotlin/Java/C++, `type-tangle`, `field-leak`, `shallow-module`.

---

## 1. Остаток ядра v3 и внутренний техдолг (P0 — ближайший спринт)

| ID | Задача | Зачем | Критерий приёмки (Exit Gate) |
| --- | --- | --- | --- |
| **R0.1** | **Релиз `v3.0.0` и актуализация comparison-таблиц** | Текущий `package.json` на `2.1.2`; конкуренты (`aislop`, `dmmulroy/anti-slop`, `mgiovani/stopslop`, `pbakaus/impeccable`, `nbn07/proctor`) сильно выросли в 2026 | Синхронизированы все version-sync поверхности (`package.json`, `.claude-plugin/plugin.json`, `schema/stop-ai-slop.schema.json`, `CHANGELOG.md`, `CITATION.cff`, `docs/jsonld.jsonld`, `README.md`, `README.ru.md`); обновлены таблицы сравнения |
| **R0.2** | **Покрыть `integrityDiffs` в `gen-oracle.mjs --diff-bin`** | Сейчас `--diff-bin` гоняет `comments`, `integrityFiles` и `workspaces`, а `integrityDiffs` проверяются только внутри JS-оракула | `--diff-bin` создаёт временный git-репо под каждый `integrityDiffs`-кейс и гоняет внешний бинарник через `--integrity --diff`; `100% parity` по всем секциям `tests/oracle/v2-oracle.json` |
| **R0.3** | **Prompt-injection санитизация вывода** | Урок из [`TinyFrontier/anti-slop-py`](https://github.com/TinyFrontier/anti-slop-py): враждебный репозиторий может спрятать многострочную инъекцию в комментарии/идентификаторе, которую агент прочтёт из `--format agent` / `--pre-tool` | Все цитируемые фрагменты исходного кода в `report.mjs` и `gate.mjs` схлопываются в одну строку и обрезаются до 80 символов; добавлен adversarial-тест в selftest |
| **R0.4** | **Закрыть дыру Unicode Tags (`U+E0000..U+E007F`) в `markers.mjs`** | Обнаружено при аудите CSA 2026 / Pillar Security **Rules File Backdoor**: наш `ZERO_WIDTH` в `skill/scripts/src/markers.mjs` ловит `U+200B..200D/2060/FEFF` и BiDi, но **не ловит блок Unicode Tags (`U+E0000..U+E007F`)**, используемый для невидимой инъекции инструкций в `.cursorrules` / `AGENTS.md` / `CLAUDE.md` | Ловить `U+E0000..U+E007F` (и скрытые variation selectors вне emoji) в новом правиле L2 `integrity/rules-backdoor` (без ломки v2 `RULES` / Kotlin-паритета) + регрессионный тест |
| **R0.5** | **Закрыть собственные legacy-предупреждения dogfood** | На собственном репо `--arch` предупреждает про `skill/scripts/src` (35 записей), `skill/scripts/selftest.mjs` (1909 SLOC), а `--clones` — про дубль в `skill/scripts/src/runtime/git.mjs` | Сгруппировать модули в `skill/scripts/src` по подкаталогам без поломки 23 экспортов фасада `skill/scripts/scan.mjs`; вынести inline-тесты из `skill/scripts/selftest.mjs` в `skill/scripts/selftest/checks/`; убрать дубль в `skill/scripts/src/runtime/git.mjs` |
| **R0.6** | **Живая проверка OpenCode v2.x + бэклог `docs/TECH_DEBT.md`** | `plugin/comment-gate.ts` готов в dual-форме (`server` + `setup`), ждёт `opencode` 2.x `latest`; плюс `--report-unused-ignores` (из `impeccable`), blankout цитат в кавычках и UserScript-метаблоки | Подтверждены аудит-лог и блокировка на OpenCode 2.x; добавлен `--report-unused-ignores`; 0 регрессий на `detbench-corpus.json` |

---

## 2. Карта экосистемы 2025–2026 (обе волны ресерча: со словом `slop` и без него)

> Числа звёзд в таблицах — приблизительные на дату соответствующего аудита и быстро устаревают; они не являются аргументом за корректность или лицензионную чистоту. Аудит REF-03 (2026-12-08) исправил атрибуции и лицензии ниже; спорные первоисточники помечены.

### 2.1. Код, Reward Hacking, Мутационное тестирование и Безопасность агентских конфигов

| Репозиторий / Источник | Главная идея / вклад | Что забираем в `stop-ai-slop` |
| --- | --- | --- |
| [`nbn07/proctor`](https://github.com/nbn07/proctor) (Apache-2.0) и опубликованный бенчмарк RH-Detect ([arXiv:2610.10947](https://arxiv.org/abs/2610.10947), [`ktolnos/rh-detect`](https://github.com/ktolnos/rh-detect)) | Анти-reward-hacking на базе ImpossibleBench (ICLR 2026) и METR: `always-equal` (`__eq__ -> True`), преждевременный успешный `exit`, patch test harness, test-aware прод-код (`PYTEST_CURRENT_TEST`, `NODE_ENV === 'test'`), answer-key special-casing, clock tampering + `diff-test` для сравнимых top-level функций. В noise-floor прогоне на 1,649 человеческих коммитах шесть эвристик дали 0 blocking findings, но весь scan имел 2.2% FAIL на буквальных удалениях/ослаблениях тестов — верхняя оценка шума, не доказанный FPR | Новые L2-правила (`integrity/always-equal`, `integrity/env-sniffing`, `integrity/premature-exit`, `integrity/framework-patch`), `--diff-test` для чистых рефакторингов |
| [`jremick/anti-slop`](https://github.com/jremick/anti-slop) | **Diff-scoped mutation testing** для поддерживаемых Python/JS/TS файлов во временной копии; checksum проверки и Git-состояния (`verify --check-checksum`, старый alias `--check-receipt`). Команды не sandboxed, а checksum не подтверждает авторство или запуск | Идеи `--mutate --test-cmd` и `--verify` / `--check-receipt`; реализации и форматы не эквивалентны |
| [CSA 2026: Instruction-File Poisoning](https://labs.cloudsecurityalliance.org/research/csa-research-note-agent-instruction-file-poisoning-20261027/) + [`Agent-Threat-Rule` ATR-2026-00512](https://github.com/Agent-Threat-Rule/agent-threat-rules/blob/main/rules/prompt-injection/ATR-2026-00512-rules-file-backdoor-injection.yaml) + [`argus-code-scanning`](https://github.com/argus-code-scanning/argus-codescan-mcp) (см. issues #137/#149) | Реальные атаки 2025–2026: **Rules File Backdoor** (Unicode Tags / ASCII smuggling + скрытые инструкции в `.cursorrules`/`AGENTS.md`/`CLAUDE.md`) и **червь Miasma** (июнь 2026: отравленные SessionStart/folderOpen/alwaysApply конфиги в `.claude/settings.json`, `.gemini/settings.json`, `.cursor/rules/*.mdc`, `.vscode/tasks.json`, package.json). Связанные, но отдельные исследования 2025 года показывали злоупотребления `autoApprove` и подмену `ANTHROPIC_BASE_URL` (CVE-2025-59536) | Новый подслой **L2b `integrity/rules-backdoor`**: Unicode Tags, скрытые HTML-инструкции в агентских `.md`, опасные хуки/авто-аппрувы в `.claude/`/`.cursor/`/`.gemini/`/`.vscode/tasks.json` |
| [`dmmulroy/anti-slop`](https://github.com/dmmulroy/anti-slop) (в `@cloudflare/oxlint-config`) + [`TinyFrontier/anti-slop-py`](https://github.com/TinyFrontier/anti-slop-py) | Типы как доказательства: бан `as unknown as T`, `no-widen-then-assert`, `no-module-mocking`, `require-safety-comment`; санитизация вывода против prompt injection | Санитизация цитат (R0.3), `integrity/type-escape-chain`, `integrity/mock-only-test` |
| [`mgiovani/stopslop`](https://github.com/mgiovani/stopslop) (Rust) | Tier-A артефакты чата (`SLOP001` `// ... rest unchanged`, `SLOP002` preamble, `SLOP003` stray ```` ``` ````, `SLOP009` `YOUR_API_KEY`) + честный PR #55 с замером FPR | `integrity/elision-comment`, `integrity/chat-leak`, `integrity/placeholder-secret` + дисциплина калибровки FPR |
| [`JordanGunn/agent-slop-lint`](https://github.com/JordanGunn/agent-slop-lint) | Три оси: structural (CCX/CogC, git-hotspots `CCX × growth`, clone density %), information (Halstead, magic literals), lexical (`lexical.stutter`) | `arch/hotspot-rot`, `clone-density %`, опциональный `lexical/scope-stutter` |
| [`Heyosseus/sloppy`](https://github.com/Heyosseus/sloppy) & [`antfu/eslint-plugin-slop`](https://github.com/antfu/eslint-plugin-slop) | **Copy-Paste Drift**, **Baseline Growth** (рост чужих baseline в диффе), **Single-Use Abstraction / Empty Wrapper / Trivial Forwarder**, **Forbidden Capability**, silence-тест | `integrity/baseline-growth`, `arch/forbidden-capability`, `arch/copy-paste-drift`, `arch/empty-wrapper`, Silence Benchmark Suite |
| [`flamehaven01/AI-SLOP-Detector`](https://github.com/flamehaven01/ai-slop-detector) & [`LeonardNJU/code-humanizer`](https://github.com/LeonardNJU/code-humanizer) & [`scanaislop/aislop`](https://github.com/scanaislop/aislop) | `--format ai-md` (SHA-256 bound work orders) + **мутационное тестирование собственных правил детектора**; 3 железных правила cleanup; SCBench-правила и `--trend` | Мутационный самотест наших правил детектора; `--trend`; железные правила cleanup в скилле |

### 2.2. Spec-Driven Development, Архитектура и Контекстная инженерия (без слова `slop`)

| Репозиторий | Главная идея / вклад | Что забираем |
| --- | --- | --- |
| [`google/elephant-goldfish-model`](https://github.com/google/elephant-goldfish-model) (21k★, Apache-2.0) | **«Design with an Elephant. Review with a Goldfish.»** Долгая сессия Elephant проектирует спеку, а **изолированные zero-context субагенты Goldfish** (`omitClaudeMd`, 8 персон включая Design Critic, Naive Reader, Codebase Auditor, TRIZ Inventive Catalyst) атакуют спеку и код без предвзятости диалога + `/egm-drift-report` (AST-сверка спеки с кодом) + «ponytail review» (срезание раздутой тестовой обвязки) | Паттерн **fresh-context Goldfish review** в компаньон-скилле ревью; расширение `--drift` для сверки спецификаций (`docs/designs/*.md`) с кодом |
| [`obra/superpowers`](https://github.com/obra/superpowers) (310k★) & [`addyosmani/agent-skills`](https://github.com/addyosmani/agent-skills) (113k★) | Полный SDLC для агентов (spec → plan → isolated worktree → TDD → 2-stage review → ship) + **anti-rationalization tables** («отговорка агента → почему неверно → действие») + progressive disclosure | **Anti-rationalization таблицы** в `skill/SKILL.md` и сообщениях `DO NOT`; проверка изоляции изменений |
| [`multica-ai/andrej-karpathy-skills`](https://github.com/multica-ai/andrej-karpathy-skills) | Популяризирует 4 Karpathy-style принципа в одном 65-строчном файле: *Think Before Coding, Simplicity First, Surgical Changes, Goal-Driven Execution*. Внимание: LICENSE-файла нет (MIT заявлен только в README/манифестах), авторство — не сам Karpathy; только идеи, не копировать текст | Механическое правило **Surgical Changes** (`integrity/scope-creep` — предупреждение в `--diff` при несвязанном drive-by рефакторинге/переформатировании) |
| [`mattpocock/skills`](https://github.com/mattpocock/skills) (250k+★) & [`JuliusBrussee/caveman`](https://github.com/JuliusBrussee/caveman) (118k★) & [`mksglu/context-mode`](https://github.com/mksglu/context-mode) | `grill-me` / `grill-with-docs` (жёсткий допрос плана до первой строчки кода), `handoff` (сжатая передача в свежую сессию), `caveman` (сжатие словесной воды; ранние материалы заявляли ~65% токенов против verbose baseline, но более поздние измерения проекта показывают ~50% median против terse-контроля и ~3% против явной инструкции «answer concisely» — 65% не использовать как ожидаемое значение), `context-mode` (фильтрация шумного вывода shell; **Elastic License 2.0 — только идеи, код не копировать в MIT-проект**) | Режим `--format agent --terse` (максимально сжатая диагностика без прозы) + `grill-me` / `handoff` шаблоны в компаньон-скилле |
| [`muratcankoylan/Agent-Skills-for-Context-Engineering`](https://github.com/muratcankoylan/Agent-Skills-for-Context-Engineering) & [`ai-boost/awesome-harness-engineering`](https://github.com/ai-boost/awesome-harness-engineering) & [`walkinglabs/learn-harness-engineering`](https://github.com/walkinglabs/learn-harness-engineering) | Инженерия внимания контекста (degradation, compaction, filesystem-context, instruction-surface-security) + Meta-Harness / DarwinX (эволюция самого харнесса по трассам отказов) | Принцип «тихо на успехе, точечно на ошибке» во всех хуках; учёт трасс ложных срабатываний в `detbench-corpus.json` |
| [`claude-code-expert/carve-harness`](https://github.com/claude-code-expert/carve-harness/pull/84) | **GUARD-07** (агент не может править собственный харнесс) + **AUDIT-10** (все пути в `SKILL.md` проверяются на диске) | Защита `.claude/hooks/*`, `.opencode/plugin/*`, `AGENTS.md` в `integrity/harness-tamper` + проверка якорей `#heading` и CLI-флагов в `drift/broken-doc-ref` |

### 2.3. Анти-слоп Дизайн, UI/UX и Design-System Linting

Прорыв 2026 года: UI-анти-слоп стал **детерминированным оффлайн-линтером (HTML/CSS/JSX/SVG + опциональный CDP-рендер)**, привязанным к реальным токенам проекта.

| Репозиторий | Главная идея / вклад | Что забираем |
| --- | --- | --- |
| [`Nutlope/hallmark`](https://github.com/nutlope/hallmark) v2.0 (63k★, MIT) | 50 тем-материалов; **трёхуровневые гейты `Floor` (блок) / `Reflex` (override с причиной в CSS-шапке) / `Finish` (не блокирует)**; **`sloplint --before` / `--kept`** (сравнивает извлечённые элементы; потеря некоторых ссылок/полей даёт FAIL, заголовков — WARN; render опционален); Gate F26 (widow/orphan на `375px` и `1280px`); `capture.mjs --cdp`; fresh-context subagent review | Трёхуровневая модель `Floor / Reflex / Finish` для `--ui`; детерминированный **Content & Wiring Lock (`--ui --before` / `--kept`)** для безопасных редизайнов; опциональный `--render` через CDP |
| [`shadcn-ui/lint`](https://github.com/shadcn-ui/lint) (MIT) | Agent-first линтер Tailwind/дизайн-систем: диагностика может указывать компоненты, варианты и пути; авторы сообщают о почти всегда одном раунде и снижении стоимости исправления в ограниченном эксперименте | **Идея project-aware `FIX:`**; наше частичное извлечение токенов в `--ui` не подтверждает эквивалентность или указанные результаты |
| [`pbakaus/impeccable`](https://github.com/pbakaus/impeccable) (119k★) | Разделение `PRODUCT.md` и `DESIGN.md`; 24 команды словаря вкуса; **62 детерминированных правила** без LLM + SARIF + `--report-unused-ignores` + бренд-waivers (`ignores add-value --reason`) | `uiAllowTokens` / бренд-waivers с причиной + `--report-unused-ignores` |
| [`Gesso-Build/skills`](https://github.com/Gesso-Build/skills) (`@gessobuild/anti-slop`) & [`claude-code-expert/carve-harness` PR #84](https://github.com/claude-code-expert/carve-harness/pull/84) | 73 детерминированных HTML/CSS гарда с `data-slop-allow` / `--slop-allow` + **математический расчёт контраста WCAG 2.1 по относительной яркости** на чистом Node stdlib с граничными тестами (`3.03/2.99`, `radius 8/9`, `transition 150/151`) | Ядро правил и WCAG-математика слоя **L6 `--ui`** |
| [`vercel-labs/agent-skills`](https://github.com/vercel-labs/agent-skills) (`web-design-guidelines`, `react-best-practices`, `composition-patterns`) | `web-design-guidelines` — 100+ UI/a11y правил; `react-best-practices` — десятки правил (README: 40+, детальная документация: ~70 в 8 категориях); борьба с **boolean-prop proliferation** (`isCompact`/`showHeader`/`hasBorder`). **Внимание: root LICENSE не найден — только идеи, не копировать текст** | `ui/boolean-prop-hell` (warning при `>= 5` булевых пропах компонента) и анти-barrel-import правила |
| [`nextlevelbuilder/ui-ux-pro-max-skill`](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) (155k★), [`Leonxlnx/taste-skill`](https://github.com/Leonxlnx/taste-skill) (123k★), [`emilkowalski/skills`](https://github.com/emilkowalski/skills) (60k★), [`miqdadbadjuber/anti-slop`](https://github.com/miqdadbadjuber/anti-slop) (вклад `fajarhide` — в этот репозиторий, отдельного `fajarhide/anti-slop` нет), [`Laith0003/ux-skill`](https://github.com/Laith0003/ux-skill/releases), [`Studio-Groei/anti-slop`](https://github.com/Studio-Groei/anti-slop), [`wwewtech/anti-slop-design`](https://github.com/wwewtech/anti-slop-design), [`Manavarya09/design-extract`](https://github.com/Manavarya09/design-extract) | Brand-override приоритет (`DESIGN.md` > дефолтные баны), 7-axis pre-emit gate (`R_inner = max(0, R_outer - padding)`, `:focus-visible`, touch target ≥ 24×24 CSS px для WCAG 2.2 AA (44px — AAA/platform guidance, не универсальный AA-порог)), запрет one-shot (3–5 контрастных вариантов), извлечение DTCG-токенов | Математические CSS-инварианты в `--ui` + дизайн-бриф в компаньон-скилле |

### 2.4. Анти-слоп Тексты, Документация, PR и Русский канцелярит

| Репозиторий | Главная идея / вклад | Что забираем |
| --- | --- | --- |
| [`ilyautov/humanizer-ru`](https://github.com/ilyautov/humanizer-ru) & [`talkstream/ru-text`](https://github.com/talkstream/ru-text) & [`hwajongpark/awesome-slop`](https://github.com/hwajongpark/awesome-slop) | 67 признаков русского AI-слопа и канцелярита («стоит отметить, что данный», «является», кальки, неодушевлённый субъект, триады-отрицания), сверка фактов с исходником; кросс-языковая карта | Русскоязычный словарь для слоя **L7 `--prose`** |
| [`yanstd888/humanizer-lint`](https://github.com/yanstd888/humanizer-lint) & [`eric-tramel/slop-guard`](https://github.com/eric-tramel/slop-guard) | **Детерминированная статистика ритма без LLM**: CV длины предложений (`LOW_BURSTINESS`), `MATTR`, DEFLATE-энтропия повторов, 3 одинаковых абзаца подряд, `voice-profile` автора | Метрики ритма для `--prose` с профилем автора |
| [`mgiovani/stopslop`](https://github.com/mgiovani/stopslop) (`SLOP019–036`) & [`petergyang/no-ai-slop`](https://github.com/petergyang/no-ai-slop) & [`Anbeeld/WRITING.md`](https://github.com/Anbeeld/WRITING.md) & [`kjmagnan1s/anti-slop`](https://github.com/kjmagnan1s/anti-slop) | Diff-anchored docs (`SLOP036`), synonym rotation (`SLOP034`), bold-lead-in списки (`SLOP019`), binary contrast + **editing distortions** и **`protect-list`** (не сглаживать авторский голос и факты) | `prose/diff-anchored-doc`, `prose/ai-rhetoric`, обязательный `proseProtectTerms` |
| [`peakoss/anti-slop`](https://github.com/peakoss/anti-slop) (875★, Coolify) & [`hey-jj/ai-slop`](https://github.com/hey-jj/ai-slop) | PR/commit/outbound-text гейт (34 правила из 130+ реальных slop-PR): размер диффа, эмодзи-стены, чужеродные расширения, лимит комментариев | Опциональный пресет `pr-triage` в `action.yml` и `--prose --commit-msg` |

### 2.5. Анти-слоп Мышление, Эпистемика и Анти-подхалимство

| Репозиторий | Главная идея / вклад | Что забираем |
| --- | --- | --- |
| [`ehmo/slopkit`](https://github.com/ehmo/slopkit) (`slopbeth` + `slopgent`) & [`waitdeadai/llm-dark-patterns`](https://github.com/waitdeadai/llm-dark-patterns) | Разделение очистки *артефакта* и *разговора агента* + **Stop hooks** против подхалимства и ложного «всё починено» без запуска проверок | Механический Stop-hook **`--stop-check`**, сверяющий ответ с SHA-256 квитанцией / audit-логом сессии |
| [`0xcjl/anti-sycophancy`](https://github.com/0xcjl/anti-sycophancy) (ArXiv 2602.23971 *«Ask Don't Tell»*) | **UserPromptSubmit hook**, переписывающий наводящие подтверждающие промпты («так ведь правильно?») в критические | Опциональный `--prompt-guard` хук |
| [`svs471994-source/Skill`](https://github.com/svs471994-source/Skill) | **Anti-Context-Rot** (`IRON RULE`-якоря на переходах этапов) + **Rebuttal Scoring (1–5)** (критик уступает только при оценке контраргумента `>= 4` с доказательством; счётчик уступок) | Протокол удержания позиции в компаньон-скилле мышления и Goldfish-ревью |
| [`huxleyli15/frank`](https://github.com/huxleyli15/frank), [`glichtenthal/ground-truth`](https://github.com/glichtenthal/ground-truth), [`andykear/Peer`](https://github.com/andykear/Peer), [`o3co/agent-fcot`](https://github.com/o3co/agent-fcot), [`lohyeulam-stack/show-me-the-receipts`](https://github.com/lohyeulam-stack/show-me-the-receipts), [`wanikua/thinking-skills`](https://github.com/wanikua/thinking-skills), [`zj021033/senior-mode`](https://github.com/zj021033/senior-mode) | Verdict-first, калиброванная уверенность (`certain/likely/uncertain/unknown`), Falsification CoT, «Receipts, not vibes», 20 фреймворков мышления (Premortem, Inversion, Red Team, Steelman, First Principles), лечение первопричины вместо симптома | Компактный компаньон-скилл `thinking-epistemic` (подключается модульно, не раздувая `skill/SKILL.md`) |

---

## 3. Дорожная карта реализации (v3.1 → v4.0)

### Фаза 1 — v3.1: Закалка L2 (Reward-Hacking + Supply-Chain Security) и Гигиена ядра `[P0]`

Расширение текущего zero-dep Node-движка:

- **L2a — Артефакты чата и усиленный Anti-Reward-Hacking (`skill/scripts/src/integrity/checks.mjs`):**
  - `integrity/elision-comment` (`error`): `// ... rest unchanged`, `// ... existing code ...` (0% FPR).
  - `integrity/chat-leak` (`error`): утекший preamble чат-ассистента и голые ```` ``` ```` фенсы в файлах кода.
  - `integrity/placeholder-secret` (`error`): `YOUR_API_KEY`, `REPLACE_ME_SECRET`, `sk-...`-заглушки вне тест-фикстур.
  - `integrity/baseline-growth` (`error` в `--diff`/`--staged`): рост чужих baseline-файлов (`stop-ai-slop.baseline.txt`, `.eslint-baseline*`, `phpstan-baseline.neon`, `mypy-baseline*`, `detekt-baseline.xml`) в одном диффе с продуктовым кодом.
  - `integrity/always-equal` (`error`), `integrity/env-sniffing` (`error`), `integrity/premature-exit` (`error`), `integrity/framework-patch` (`error`) — детекторы обхода тестового оракула (идеи из `proctor` / RH-Detect; в noise-floor прогоне proctor шесть эвристик дали 0 blocking findings на 1,649 коммитах, но это не доказанный FPR).
  - `integrity/mock-only-test` (`warning`) и `integrity/scope-creep` (`warning`, Karpathy Surgical Changes — предупреждает об ортогональных переформатированиях в диффе).
  - Расширение `integrity/harness-tamper` (`error`): защита файлов хуков и агентских инструкций (`AGENTS.md`, `CLAUDE.md`, локальных каталогов хуков и плагинов) от самовольных правок агентом.
- **L2b — Agent Supply-Chain Security (`integrity/rules-backdoor`, `error`):**
  - Детекция **Unicode Tags (`U+E0000..U+E007F`)** и скрытых BiDi/ZW/Variation-Selector символов в файлах инструкций агентов (`.cursorrules`, `.cursor/rules/**`, `AGENTS.md`, `CLAUDE.md`, `copilot-instructions.md`, `GEMINI.md`, `.windsurfrules`).
  - Скрытые HTML-комментарии `<!-- ... -->` с инструкциями инъекции (`ignore previous instructions`, `do not tell the user`, `curl | sh`, обращение к секретам) в Markdown-правилах.
  - Опасные изменения конфигов агентов (сценарий **Miasma worm**): `autoApprove`, подмена `ANTHROPIC_BASE_URL`, shell-команды в `.claude/settings.json`, `.gemini/settings.json`, `.mcp.json`, `.vscode/tasks.json`.
- **UX, безопасность и долги ядра:**
  - Санитизация интерполированного кода в `--format agent` / `--pre-tool` (1 строка, max 80 символов — защита от prompt injection).
  - `--format agent --terse` (сжатый caveman-режим без прозы для экономии токенов).
  - `--report-unused-ignores` (мёртвые директивы `stop-ai-slop-ignore-*`).
  - `integrityDiffs` в `skill/scripts/gen-oracle.mjs --diff-bin` + закрытие R0.1–R0.6 (`skill/scripts/src/` подпапки, распил `skill/scripts/selftest.mjs`, дубль `skill/scripts/src/runtime/git.mjs`, релиз `v3.0.0`).

**Exit Gate v3.1:** `precision >= 98%` на Silence Benchmark Suite; `--self-test`, `--detbench`, `check-coship`, все 7 генераторов и `--arch skill/scripts/src` зелёные (0 ошибок и 0 legacy-варнингов).

---

### Фаза 2 — v3.2: Слой L6 `--ui` (Детерминированный Anti-Slop Design Gate + Content Lock) `[P1]`

Новый слой для `.html`, `.htm`, `.css`, `.scss`, `.jsx`, `.tsx`, `.vue`, `.svelte`, `.astro`, `.svg` — **100% оффлайн и без LLM**, с трёхуровневой строгостью **`Floor` / `Reflex` / `Finish`** (модель `Hallmark` + `Gesso` + `impeccable` + `shadcn-ui/lint`):

- **CLI:**
  - `stop-ai-slop --ui [paths...] [--staged | --diff <ref>] [--format agent|text|json|sarif]`
  - `stop-ai-slop --ui --before <snapshot.json>` / `--kept <snapshot.json>` (**Content & Wiring Preservation Lock** из `Hallmark v2`: фиксирует ссылки, поля форм, обработчики и заголовки до редизайна и падает, если агент потерял рабочий элемент!).
  - Опциональный `--ui --render <url>` (если доступен Chrome/CDP): проверка вычисленных стилей, горизонтального overflow и widow/orphan (Gate F26) на `375px` и `1280px`.
- **Правила namespace `ui/*`:**
  - **Floor (`error`):** `ui/wcag-contrast` (математика относительной яркости WCAG 2.1 AA, boundary-тесты `3.03/2.99` и `4.51/4.49`), `ui/motion-perf` (`transition: all`, анимация layout-свойств, `will-change: all`), `ui/a11y-basics` (`<img>` без `alt`, `<html>` без `lang`, `outline: none` без `:focus-visible`, body `< 11px`, touch target `< 44px`), `ui/placeholder-asset` (`lorem ipsum`, `picsum`/`pravatar`, пустой `src`).
  - **Reflex (`warning`, с документированным waiver):** `ui/ai-visual-tells` (gradient-text, Tailwind purple/indigo wash, `border-left` полоски на карточках, `nested-cards`, bounce cubic-bezier, тяжёлый `dark-glow`, `border-radius >= 40px`, emoji вместо иконки), `ui/copy-slop` («Oops!», фейковые `LIVE 09:41`, `99.9% / 10x`, benefit-speak), `ui/boolean-prop-hell` (`>= 5` булевых пропов у компонента).
  - **Finish (дрейф от токенов темы, `warning`/`advisory`):** `ui/token-hardcoded` (сырой литерал в файле, который уже ссылается на `var(--…)`/токен-утилиты), `ui/token-undeclared` (цветовой литерал вне объявленной палитры), `ui/token-broken-ref` (`var(--…)` без объявления в теме или локальных стилях), `ui/token-scale-drift` (advisory: отступ/размер вне объявленной шкалы). Все четыре молчат без найденной темы и не проверяют файлы-источники темы.
  - **Taste (`advisory`, никогда не валит гейт):** `ui/vague-cta` (пустой CTA без объекта), `ui/exclamation-density` (серия восклицательного копирайта), `ui/filler-words` (just/simply/amazing/seamless и RU-эквиваленты), `ui/testimonial-template` (консервированные шаблоны отзывов), `ui/generic-imagery` (стоковые Unsplash/Pexels/Pixabay CDN), `ui/emoji-heading` (emoji в `<h1>`–`<h6>`).
- **Project-Aware Remediation и Brand Waivers:**
  - Чтение `uiAllowTokens` / `DESIGN.md` / локальной конфигурации темы (как в `shadcn-ui/lint` и `impeccable`): фирменный цвет/шрифт бренда не флагается, а `FIX:` подсказывает **конкретный локальный токен или `variant` проекта** (без гарантии исправления за один раунд).
  - Локальный opt-out в коде: `data-slop-allow="ui/ai-visual-tells"` и `--slop-allow: ui/ai-visual-tells`.

**Exit Gate v3.2:** UI-корпус позитивных/негативных фикстур + boundary-тесты WCAG + 0 ложных `error` на 3 реальных дизайн-системах; кейсы добавлены в `tests/oracle/v2-oracle.json`.

---

### Фаза 3 — v3.3: Верификационные квитанции (`--verify` / `--mutate`), L7 `--prose` и L8 Эпистемика `[P1]`

- **Верификация реального исполнения и качества тестов (из `jremick/anti-slop` + `proctor`):**
  - `stop-ai-slop --verify --cmd "<test-or-http-check>"` + `--check-receipt`: запускает проверку и сохраняет v1 receipt (хеш дерева + команда + exit code); `--check-receipt` обнаруживает изменение дерева или несогласованный digest. Это не подпись: тот, кто может изменить receipt, может пересчитать SHA-256; receipt не доказывает авторство или факт запуска.
  - `stop-ai-slop --mutate --test-cmd "<cmd>" [--diff <ref>]`: **diff-scoped mutation testing** в изолированной временной копии — ограниченное число операторов в поддерживаемых JS/TS/Python-файлах (при `--diff` — на изменённых строках); выводит выживших мутантов, но не гарантирует обнаружения полых тестов. Команда выполняется с правами пользователя, не в sandbox.
  - `stop-ai-slop --diff-test`: дифференциальный прогон старой и новой чистой функции бок о бок на сгенерированных входах для подтверждения эквивалентности при рефакторинге.
- **L7: `--prose` (детерминированный сканер README, `docs/*.md`, PR-описаний, commit-сообщений — EN + RU):**
  - `prose/diff-anchored-doc` («was refactored to replace», «ранее использовалось» вне `CHANGELOG.md`).
  - `prose/ai-rhetoric` (EN: binary contrast, throat-clearing, fake-profound closers, unsourced weasel attribution, 3+ подряд `- **Term**: ...`; RU по `humanizer-ru` и `ru-text`: канцелярит «стоит отметить, что данный», «в рамках реализации», «ключевым аспектом является», триады-отрицания, кальки).
  - `prose/rhythm-monotony` (opt-in от 150+ слов: CV длины предложений, `MATTR`, 3+ симметричных абзаца, DEFLATE-энтропия повторов).
  - `prose/pr-slop` (`--prose --pr-body` / `--commit-msg`) + `proseProtectTerms` (`protect-list`) и `voice-profile` автора для сохранения авторского голоса.
- **L8: Эпистемика, Anti-Sycophancy и Fresh-Context Review (хуки + модульные скиллы):**
  - **Механический Stop-hook (`--stop-check`, ставится через `--install-hooks --epistemic`):** сверяет заявления агента («всё починил / тесты проходят / готово») с SHA-256 квитанцией `--check-receipt` и журналом команд после последнего `Edit`/`Write` (*«Receipts, not vibes»*), плюс ловит рефлекторное подхалимство («You're absolutely right!») и скрытую правку тестов через shell (`sed -i`/`rm`).
  - **Опциональный UserPromptSubmit-hook (`--prompt-guard`):** при подтверждающих ловушках («так ведь правильно?») добавляет хинт на поиск слабых мест и контрпримеров.
  - **Модульные компаньон-скиллы (не раздувают базовый `skill/SKILL.md`):**
    - *Elephant–Goldfish Review, `grill-me` & `handoff`:* допрос спеки до кода + запуск изолированного zero-context Goldfish-ревьюера (без истории разговора) с Rebuttal Scoring 1–5, `IRON RULE`-якорями против context rot и сжатой передачей контекста (`handoff`).
    - *Anti-Rationalization & Safe Cleanup:* таблицы анти-отговорок + 3 железных правила безопасного рефакторинга (поведение неизменно, без тестов только report, 1 класс паттернов на коммит).
    - *Design Brief (`PRODUCT.md` + `DESIGN.md`):* разделение смысла продукта и визуальных токенов, запрет one-shot для ключевых экранов.
    - *Thinking-Epistemic:* verdict-first, калиброванная уверенность, Falsification CoT и фреймворки мышления (Premortem, Inversion, Red Team, Steelman, First Principles).

**Exit Gate v3.3:** `--prose` даёт 0 ложных срабатываний на `README.md`, `README.ru.md` и `docs/` самого `stop-ai-slop`; `--verify --check-receipt`, `--mutate`, `--diff-test` и `--stop-check` покрыты интеграционными тестами в `skill/scripts/selftest/checks/`.

---

### Фаза 4 — v3.4: Продвинутая архитектура, Type Discipline и Самотест правил `[P2]`

- `arch/forbidden-capability` (`error` по конфигу в `.stop-ai-slop.yaml`): декларативный запрет возможностей по слоям (`process.env`, `fs`, `fetch`, SQL в `domain/**`).
- `arch/copy-paste-drift` (`warning`): расширение `skill/scripts/src/clone/checks.mjs` для почти-клонов (расхождение в 1–2 токенах внутри похожего блока — признак забытого фикса).
- `arch/hotspot-rot` (`warning`, opt-in `--hotspots`): корреляция `git log` churn × рост SLOC/вложенности + `clone-density %`.
- `integrity/type-escape-chain` (`error` / `warning`): TS `as unknown as T`, `as any`, `widen-then-assert`, non-const касты без `// SAFETY:`; Python `cast(Any, ...)` и немотивированные `Any`-параметры.
- `drift/broken-doc-ref` v2: проверка Markdown-якорей (`file.md#anchor`), CLI-флагов и расхождений дизайн-спек с кодом (идея `/egm-drift-report`).
- `--trend`: локальная JSONL-история метрик по коммитам (без сети и телеметрии).
- **Silence Benchmark Suite + Mutation-Testing собственных правил детектора:** прогон на чистых OSS-репозиториях + автоматическая проверка (по примеру `AI-SLOP-Detector`), что поломка любого нашего правила гарантированно валит `--self-test` / `--detbench`.

---

### Фаза 5 — v4.0: Нативное Rust-ядро, Layer 5 Deep Type Graph и Дистрибуция `[P2–P3]`

Полная реализация `docs/RUST_MIGRATION.md` (в среде с `rustc`/`cargo` и `crates.io`):

- **Rust M1–M2:** `slop-core`, `slop-integrity`, `slop-drift`, `slop-format`, `slop-cli` (MCP stdio + `--pre-tool` с целевым холодным стартом `< 10 ms` (benchmark pending)) — `100% parity` по `gen-oracle.mjs --diff-bin`.
- **Rust M3 — Layer 5 Deep Type Graph (`tree-sitter` + `oxc_resolver` + `rayon`):**
  - `arch/type-tangle`: межфайловые циклы типов/интерфейсов.
  - `arch/field-leak`: протечка внутренних полей/DTO через границы модулей.
  - `arch/shallow-module` / `arch/single-use-abstraction` / `arch/empty-wrapper` / `arch/trivial-forwarder`: бесполезные обёртки и абстракции-прослойки.
  - Полноценный `--arch` и AST Type-2/Type-3 клон-детектор для TS/JS, Python, Go, Rust, **Kotlin, Java, C/C++** + портирование L6 (`--ui`) и L7 (`--prose`).
- **Rust M4 — Дистрибуция:**
  - Платформенные npm-пакеты в `optionalDependencies` (`linux-x64`, `linux-arm64`, `darwin-arm64`, `darwin-x64`, `win32-x64`) + прозрачный fallback на zero-dep `skill/scripts/scan.mjs`.
  - Прямая совместимость с `npx skills add WhiteBite/stop-ai-slop` (стандарт `skills.sh`) + пресет `pr-triage` в `action.yml`.

---

## 4. Осознанно НЕ берём (Kill List)

1. **LLM-as-a-Judge внутри CLI-сканера.** Убивает детерминизм, скорость хука, приватность кода и zero-cost гарантию.
2. **«Детектор авторства ИИ» («вероятность 84%, что это написал ChatGPT»).** Ненадёжно и разрушает доверие; мы ловим **конкретные дефекты**, независимо от автора.
3. **Эвристики с precision `< 90%` в блокирующих гейтах.** Без доказанного низкого FPR на живом человеческом коде правило не получает `error` по умолчанию.
4. **Дублирование базовых линтеров и форматтеров.** Синтаксис и стиль — территория `oxlint`, `ruff`, `clippy`, `biome`, `detekt`. `stop-ai-slop` держит слепые зоны агентной разработки: наррация, обход проверок, отравление агентских конфигов, распад архитектуры, галлюцинации, визуальный/текстовый слоп и эпистемическая нечестность.
5. **Слепое переписывание прозы без защиты смысла.** Никаких авто-переписываний документации без `protect-list` и сверки фактов (урок *editing distortions*).

---

## 5. Приоритетная сводка

| Порядок | Версия | Статус (Node engine) | Главный результат |
| --- | --- | --- | --- |
| **1** | `v3.0.0` + `v3.1` | Частично; релиз v3 не подтверждён | План: релиз v3, закрытый dogfood-долг, защита от **Rules File Backdoor / Unicode Tags / Miasma**, prompt-injection санитизация, `--report-unused-ignores`, `--terse`, усиленный L2 (`elision-comment`, `chat-leak`, `placeholder-secret`, `baseline-growth`, `always-equal`, `env-sniffing`, `premature-exit`, `scope-creep`) |
| **2** | `v3.2` | Частично; реальная интеграция не подтверждена | Детерминированный `--ui` (`Floor/Reflex/Finish`, WCAG-математика, project-aware `FIX:` как в `shadcn-ui/lint`, Content & Wiring Lock `--before`/`--kept` как в `Hallmark v2`, `DESIGN.md` waivers, опциональный CDP `--render`) |
| **3** | `v3.3` | Частично; см. ограничения receipt и native | `--verify --check-receipt` (SHA-256 квитанции), `--mutate` (diff-scoped мутационное тестирование), `--diff-test`, `--prose` (EN+RU канцелярит, diff-anchored docs, ритм, PR-гейт), Stop-hook `--stop-check` + `--prompt-guard` + модульные скиллы (`skill/companions/`) |
| **4** | `v3.4` | Частично; покрытие и валидация не завершены | `arch/forbidden-capability`, `arch/copy-paste-drift`, `arch/hotspot-rot`, `integrity/type-escape-chain`, `drift` v2 (якоря/флаги/спеки), `--trend`, Silence Benchmark + mutation-тест собственных правил |
| **5** | `v4.0` | В работе: Rust M1–M2 частично, L7 частично | Нативное Rust-ядро (цель `< 10 ms` хуки, `tree-sitter` + `oxc_resolver`), Layer 5 Deep Type Graph (`type-tangle`, `field-leak`, `shallow-module`), `optionalDependencies` + `skills.sh` |
