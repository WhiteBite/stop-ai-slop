# Roadmap `stop-ai-slop` (v3.1 → v4.0)

План развития `stop-ai-slop` от текущего состояния ветки v3 (слои L1–L4b + `--format agent` + circuit breaker + Golden Differential Oracle + `--cache`) до полного кросс-дисциплинарного харнесса верификации AI-агентов: **код, архитектура, дизайн/UI, тексты/PR и эпистемика мышления**.

Связанные документы: `docs/V3_SPEC.md`, `docs/RUST_MIGRATION.md`, `docs/TECH_DEBT.md`.

---

## 0. Фильтр отбора (Anti-Bloat Policy)

Исследование экосистемы 2025–2026 годов дало главный инженерный урок (наглядно подтверждённый публичным бенчмарком [`mgiovani/stopslop` PR #55](https://github.com/mgiovani/stopslop/pull/55), где наивные правила вроде «переизобретённый stdlib» показали precision `0.23–0.47` — хуже монетки): **не каждая идея из хайповых анти-слоп реп должна попадать в `error`-гейт CLI**.

Поэтому каждая задача в этом roadmap проходит жёсткую сортировку по трём слоям:

1. **Детерминированный CLI-движок (`stop-ai-slop`)** — только проверки без LLM, без сети и без токенов, exit `0/1/2`. Порог допуска в `error`: измеренный precision `>= 95%` на реальном человеческом корпусе + regression test for silence («чистая» кодовая база даёт `0` находок). Всё, что ниже `95%`, живёт как `warning` или opt-in.
2. **Механические хуки жизненного цикла (`--pre-tool`, `--stop-check`, `--install-hooks`)** — проверяют факты сессии на границе инструментов (например, запускалась ли команда проверки после последнего редактирования, прежде чем агент напишет «всё починено»).
3. **Модульные скиллы (`skill/`)** — когнитивные, дизайн-критические и редакторские протоколы (анти-подхалимство, фреймворки мышления, кураторство вкуса, защита голоса), где суждение зависит от контекста задачи, но финальный выход всё равно упирается в механический гейт.

---

## 1. Остаток ядра v3 и внутренний техдолг (P0 — ближайший спринт)

То, что осталось до закрытия v3.0 и расчистки собственного dogfood-долга:

| ID | Задача | Зачем | Критерий приёмки (Exit Gate) |
| --- | --- | --- | --- |
| **R0.1** | **Релиз `v3.0.0` и актуализация comparison-таблиц** | Текущий `package.json` на `2.1.2`; конкуренты (`aislop`, `dmmulroy/anti-slop`, `mgiovani/stopslop`, `pbakaus/impeccable`) сильно изменились за 2026 год | Синхронизированы все version-sync поверхности (`package.json`, `.claude-plugin/plugin.json`, `schema/stop-ai-slop.schema.json`, `CHANGELOG.md`, `CITATION.cff`, `docs/jsonld.jsonld`, `README.md`, `README.ru.md`); обновлены таблицы сравнения |
| **R0.2** | **Покрыть `integrityDiffs` в `gen-oracle.mjs --diff-bin`** | Сейчас `--diff-bin` гоняет `comments`, `integrityFiles` и `workspaces`, а `integrityDiffs` проверяются только внутри JS-оракула | `--diff-bin` создаёт временный git-репо под каждый `integrityDiffs`-кейс и гоняет внешний бинарник через `--integrity --diff`; `100% parity` по всем секциям `tests/oracle/v2-oracle.json` |
| **R0.3** | **Prompt-injection санитизация вывода** | Урок из [`TinyFrontier/anti-slop-py`](https://github.com/TinyFrontier/anti-slop-py): враждебный репозиторий может положить многострочную инъекцию в комментарий/идентификатор, которую агент прочтёт из `--format agent` / `--pre-tool` | Все цитируемые фрагменты исходного кода в `report.mjs` и `gate.mjs` схлопываются в одну строку и обрезаются до 80 символов; добавлен adversarial-тест в selftest |
| **R0.4** | **Закрыть собственные legacy-предупреждения dogfood** | На собственном репо `--arch` предупреждает про `skill/scripts/src` (35 записей), `skill/scripts/selftest.mjs` (1909 SLOC), а `--clones` — про дубль в `skill/scripts/src/git.mjs:107` и `:202` | Сгруппировать модули в `skill/scripts/src` по подкаталогам без поломки 23 экспортов фасада `skill/scripts/scan.mjs`; вынести inline-тесты из `skill/scripts/selftest.mjs` в `skill/scripts/selftest/checks/`; убрать дубль в `skill/scripts/src/git.mjs` |
| **R0.5** | **Живая проверка OpenCode v2.x** | `plugin/comment-gate.ts` готов в dual-форме (`server` + `setup`), но ждёт переключения `opencode` `latest` на 2.x (см. `docs/TECH_DEBT.md`) | Подтверждены аудит-лог `loaded`, блокировка slop/integrity на `write`/`edit`, формат defect-ошибки в UI агента |
| **R0.6** | **Уточнить граничные FP из бэклога `docs/TECH_DEBT.md`** | Цитаты в кавычках внутри комментариев (`// never write "we used to"`), UserScript-метаблоки `// ==UserScript==`, `--report-unused-ignores` (идея из [`pbakaus/impeccable`](https://github.com/pbakaus/impeccable)) | Добавить `--report-unused-ignores` (флагает мёртвые `stop-ai-slop-ignore-*`); blankout цитат и UserScript-эксемпт — после проверки нулевой регрессии на `detbench-corpus.json` |

---

## 2. Обзор экосистемы 2025–2026: что нового вышло и что забираем

Глубокий срез по открытым репозиториям и практикам 2025–2026 годов по пяти осям: **код**, **архитектура**, **дизайн/UI**, **тексты/PR/RU** и **мышление/эпистемика**.

### 2.1. Код и Evidence-Based Static Analysis

| Репозиторий | Главная идея / вклад | Что забираем в `stop-ai-slop` |
| --- | --- | --- |
| [`dmmulroy/anti-slop`](https://github.com/dmmulroy/anti-slop) (принято в `@cloudflare/oxlint-config`) + [`TinyFrontier/anti-slop-py`](https://github.com/TinyFrontier/anti-slop-py) | Типы как доказательства, а не декорация: бан `as unknown as T`, `no-widen-then-assert`, `no-module-mocking` («замокали всё и ассертим мок»), `require-safety-comment` для кастов; санитизация вывода против prompt-injection | Санитизация цитат в диагностике (R0.3); правила `integrity/type-escape-chain` и `integrity/mock-only-test` |
| [`mgiovani/stopslop`](https://github.com/mgiovani/stopslop) (Rust) | Tier A механические артефакты чата: `SLOP001` (`// ... rest unchanged` — AI обрезал код!), `SLOP002` (preamble «Certainly! Here's...»), `SLOP003` (голые ```` ``` ```` в коде), `SLOP009` (`YOUR_API_KEY` / placeholder-секреты), `SLOP046–048` (AI-метаданные в PNG/JPEG/WebP); честная калибровка FPR в PR #55 | Новые Tier-A правила в L2 (`integrity/elision-comment`, `integrity/chat-leak`, `integrity/placeholder-secret`); дисциплина калибровки на human-vs-machine корпусе |
| [`JordanGunn/agent-slop-lint`](https://github.com/JordanGunn/agent-slop-lint) | Три оси деградации: **structural** (CCX/CogC, git-hotspots `CCX × growth`, clone density %), **information** (Halstead volume, magic literals), **lexical** (`lexical.stutter`: `UserService.user_update_user_profile`) | `arch/hotspot-rot` (`churn × SLOC/complexity`), метрика `clone-density %` по репо, опциональный `lexical/scope-stutter` |
| [`Heyosseus/sloppy`](https://github.com/Heyosseus/sloppy) | **Copy-Paste Drift** (почти-копия с одним забытым отличием), **Baseline Growth** (рост чужих baseline в диффе), **Single-Use Abstraction / Empty Wrapper**, **Forbidden Capability**, **regression test for silence** | `integrity/baseline-growth` (рост любых baseline-файлов в диффе), `arch/forbidden-capability`, `arch/copy-paste-drift`, `arch/empty-wrapper`, эталонный silence-корпус |
| [`antfu/eslint-plugin-slop`](https://github.com/antfu/eslint-plugin-slop) | `no-trivial-functions` (проброски с `< N` вызовами), `no-static-only-class`, `no-jargon` в комментариях, `no-em-dash` | `arch/trivial-forwarder` (в Layer 5 / AST) |
| [`LeonardNJU/code-humanizer`](https://github.com/LeonardNJU/code-humanizer) | 16 паттернов кода (необоснованные `try: import ... except ImportError`, paranoid re-validation, `_v2`-мусор) + 3 железных правила cleanup (поведение неизменно, нет тестов → только отчёт, 1 класс паттернов на коммит) | Компаньон-скилл безопасного де-слоппинга + `integrity/unjustified-fallback` (opt-in) |
| [`scanaislop/aislop`](https://github.com/scanaislop/aislop) | Правила из **SlopCodeBench (SCBench, arXiv 2603.24755)** (`python-chained-dict-get`, `python-isinstance-ladder`, `python-range-len-loop`), `trend` по коммитам, unused-deps | Локальный `--trend` (JSONL-история по коммитам без сети) и точечные SCBench-правила |
| [`imMamdouhaboammar/anti-slop-engineering`](https://github.com/imMamdouhaboammar/anti-slop-engineering) | 201 инженерный антипаттерн в 13 доменах + Test Integrity Protocol + Evidence-first PR Review | Сверка покрытия нашего L2 против Test Integrity Protocol |

### 2.2. Архитектура и Harness Engineering

| Источник / Репозиторий | Ключевой паттерн | Что забираем |
| --- | --- | --- |
| Harness Engineering 2026 ([`claude-code-expert/carve-harness`](https://github.com/claude-code-expert/carve-harness/pull/84), [Augment Guide](https://www.augmentcode.com/guides/harness-engineering-ai-coding-agents), [AgentPatterns](https://www.agentpatterns.ai/training/copilot/harness-engineering/)) | **GUARD-07**: харнесс, который агент может редактировать, — не харнесс. **AUDIT-10**: самопроверка того, что все пути/references в `SKILL.md` и `AGENTS.md` реально существуют. **Constrained Solution Spaces**: правила архитектуры задают один валидный способ | Расширить `integrity/harness-tamper` защитой `.claude/hooks/*`, `.opencode/plugin/*`, `AGENTS.md`; расширить `drift/broken-doc-ref` проверкой Markdown-якорей (`#section`) и CLI-флагов; добавить `arch/forbidden-capability` |
| [`HackingGate/uphold`](https://github.com/topics/ai-slop-detector) & [`peeramid-labs/sloppoke`](https://github.com/topics/ai-slop-detection) | Политики качества как код (policy-as-code) на Rust для суб-10ms гейтинга агентов | Ориентир архитектуры для `crates/` в `docs/RUST_MIGRATION.md` |

### 2.3. Анти-слоп Дизайн и UI/UX

Главный прорыв 2026 года: **анти-слоп в UI перестал быть «промптом про вкус» и стал детерминированным статическим линтером HTML/CSS/JSX/SVG без LLM**.

| Репозиторий | Главная идея / вклад | Что забираем |
| --- | --- | --- |
| [`pbakaus/impeccable`](https://github.com/pbakaus/impeccable) (119k★) | Разделение `PRODUCT.md` (суть продукта) и `DESIGN.md` (токены); 24 глагола дизайна (`polish`, `distill`, `harden`, `bolder`); **62 детерминированных правила** без LLM + SARIF + `--report-unused-ignores` + точечные waiver-исключения (`ignores add-value --reason`) | Концепция `uiAllowTokens` / `DESIGN.md` waivers (чтобы бренд-цвет или бренд-шрифт не флагался) и `--report-unused-ignores` |
| [`Gesso-Build/skills`](https://github.com/Gesso-Build/skills) (`@gessobuild/anti-slop`) | **73 детерминированных HTML/CSS гарда** с автофиксами и ревьюируемым opt-out (`data-slop-allow`, `--slop-allow`): `gradient-text`, `indigo-accent`, `nested-cards`, `transition: all`, анимация layout-свойств, `bounce-easing`, `dark-glow`, `over-rounded-card`, `lorem-ipsum`, `live-clock-eyebrow`, `fabricated-precision` (`99.9% / 10x`), `apologetic-error-copy` («Oops!»), `missing-alt`, `placeholder-image` | Основа для нового детерминированного слоя **L6 `--ui`** |
| [`claude-code-expert/carve-harness` PR #84](https://github.com/claude-code-expert/carve-harness/pull/84) (`check-slop.mjs`) | 34 детерминированных правила на чистом Node stdlib + **математический расчёт контраста WCAG 2.1 по относительной яркости** + граничные тесты (`3.03/2.99`, `radius 8/9`, `transition 150/151`) | Прямая референс-архитектура zero-dep Node-детектора с WCAG-математикой и boundary-тестами |
| [`Laith0003/ux-skill`](https://github.com/Laith0003/ux-skill/releases) | 171 оффлайн-правило + brand-override (если бренд — Stripe, фиолетовый разрешён) + wrap-aware mobile проверки | Правило приоритета бренд-токенов над дефолтными анти-слоп запретами |
| [`miqdadbadjuber/anti-slop`](https://github.com/topics/anti-slop) / [`fajarhide/anti-slop`](https://github.com/fajarhide/anti-slop) | Трёхуровневая модель (**Hard Gate / Purpose-Gate / Quality Lock**) и тезис «анти-слоп — это фильтр, а не вкус; направление задаёт `DESIGN.md`» | Архитектура строгости для `--ui` + шаблон `DESIGN.md` в компаньон-скилле |
| [`Leonxlnx/taste-skill`](https://github.com/topics/anti-slop) (123k★), [`Nutlope/hallmark`](https://explainx.ai/blog/nutlope-hallmark-anti-ai-slop-design-skill-july-2026), [`Studio-Groei/anti-slop`](https://github.com/Studio-Groei/anti-slop), [`wwewtech/anti-slop-design`](https://github.com/wwewtech/anti-slop-design), [`AThevon/genjutsu`](https://github.com/topics/anti-ai-slop) | 7-axis pre-emit gate (`R_inner = max(0, R_outer - padding)`, `:focus-visible`, `>= 44px` touch target), запрет на one-shot (сначала 5 разных вариантов), interaction thesis до кода | Чек-лист дизайн-скилла и математические CSS-инварианты |

### 2.4. Анти-слоп Тексты, Документация, PR и Русский язык (Канцелярит)

| Репозиторий | Главная идея / вклад | Что забираем |
| --- | --- | --- |
| [`ilyautov/humanizer-ru`](https://github.com/ilyautov/humanizer-ru) & [`talkstream/ru-text`](https://github.com/zhuyansen/awesome-humanizer-skills) & [`hwajongpark/awesome-slop`](https://github.com/ravsau/awesome-ai-slop-removal) | 67 признаков русского AI-слопа и канцелярита («стоит отметить, что данный», «является», кальки, неодушевлённый субъект, триады-отрицания), сверка фактов с исходником; кросс-языковая карта (RU/KO/ZH) | Русскоязычный словарь для слоя **L7 `--prose`** (документация, README, релиз-ноты) |
| [`yanstd888/humanizer-lint`](https://github.com/yanstd888/humanizer-lint) & [`eric-tramel/slop-guard`](https://github.com/ravsau/awesome-ai-slop-removal) | **Детерминированная статистика ритма без LLM**: CV длины предложений (`LOW_BURSTINESS`), `MATTR` (лексическое разнообразие), DEFLATE-энтропия повторов, 3 одинаковых по длине абзаца подряд, `voice-profile` автора | Метрики ритма для `--prose` с калибровкой по авторскому профилю |
| [`mgiovani/stopslop`](https://github.com/mgiovani/stopslop) (`SLOP019–036`) & [`petergyang/no-ai-slop`](https://github.com/petergyang/no-ai-slop) | Diff-anchored docs (`SLOP036`: «was added to replace» в README вместо описания текущего поведения), synonym rotation (`SLOP034`), bold-lead-in списки (`SLOP019`), binary contrast (`It's not X. It's Y.`) | Прямые правила для документации репозиториев (`prose/diff-anchored-doc`, `prose/ai-rhetoric`) |
| [`Anbeeld/WRITING.md`](https://github.com/ravsau/awesome-ai-slop-removal) & [`kjmagnan1s/anti-slop`](https://github.com/kjmagnan1s/anti-slop) | Каталог **editing distortions** (как де-слоппинг тихо искажает факты/нюансы) и **`protect-list`** (что нельзя сглаживать, чтобы не убить голос автора) | Обязательный `proseProtectTerms` / `protect-list` в конфиге, запрет «слепого переписывания» |
| [`peakoss/anti-slop`](https://github.com/peakoss/anti-slop) (875★, Coolify) & [`hey-jj/ai-slop`](https://github.com/topics/ai-slop-detector) | PR/commit/outbound-text гейт (34 правила, выведенных из 130+ реальных slop-PR): размер диффа, эмодзи-стены в описании, чужеродные расширения, лимит комментариев | Опциональный пресет `mode: pr-triage` в `action.yml` и `--prose --commit-msg` |

### 2.5. Анти-слоп Мышление, Эпистемика и Анти-подхалимство

| Репозиторий | Главная идея / вклад | Что забираем |
| --- | --- | --- |
| [`ehmo/slopkit`](https://github.com/ehmo/slopkit) (`slopbeth` + `slopgent`) | Чёткое разделение: **артефакт** (код/док) и **разговор агента** (честность о том, что реально запускалось; запрет на «всё работает» без проверки) | Идея **Stop-hook `--stop-check`**, который механически сверяет заявление агента с журналом реально запущенных проверок! |
| [`waitdeadai/llm-dark-patterns`](https://github.com/topics/sycophancy) | Claude Code **Stop hooks** на текстовой границе: перехват подхалимства, ложного успеха (`false-success`), патернализма, permission-loops | Реализация детерминированного `--stop-check` в `--install-hooks --epistemic` |
| [`0xcjl/anti-sycophancy`](https://github.com/0xcjl/anti-sycophancy) (ArXiv 2602.23971 *«Ask Don't Tell»*) | **UserPromptSubmit hook**, переписывающий наводящие подтверждающие промпты («сделай X, так ведь правильно?») в критические | Опциональный `--prompt-guard` хук (выключен по умолчанию, ставится флагом) |
| [`svs471994-source/Skill`](https://github.com/svs471994-source/Skill) | **Anti-Context-Rot** (`IRON RULE`-якоря на переходах этапов) + **Rebuttal Scoring (1–5)**: критик уступает только при оценке контраргумента `>= 4` с доказательством; счётчик `concession rate`, запрет на 2 уступки подряд | Включить в компаньон-скилл мышления и в long-session напоминания харнесса |
| [`huxleyli15/frank`](https://github.com/huxleyli15/frank), [`glichtenthal/ground-truth`](https://glichtenthal.github.io/agent-skills/ground-truth/), [`andykear/Peer`](https://github.com/topics/sycophancy-prevention), [`o3co/agent-skill-fcot`](https://github.com/topics/sycophancy), [`lohyeulam-stack/show-me-the-receipts`](https://github.com/topics/anti-sycophancy), [`wanikua/thinking-skills`](https://github.com/wanikua/thinking-skills), [`zj021033/senior-mode`](https://github.com/topics/anti-sycophancy), [`alexgreensh/attention-span`](https://github.com/topics/anti-slop) | Verdict-first, калиброванная уверенность (`high/med/low/unknown`), Falsification Chain of Thought, «Receipts, not vibes» (факты vs неизвестное), 20 фреймворков мышления (Premortem, Inversion, Red Team, Steelman, First Principles), лечение первопричины вместо симптома | Единый компактный компаньон-скилл `thinking-epistemic` (без раздувания базового `skill/SKILL.md`) |

---

## 3. Дорожная карта реализации (v3.1 → v4.0)

### Фаза 1 — v3.1: Закалка L2 (Code & Chat Artifacts) + Гигиена ядра `[P0]`

Расширение существующего Node-движка без внешних зависимостей:

- **Новые детерминированные правила в L2 (`skill/scripts/src/integrity/checks.mjs`):**
  - `integrity/elision-comment` (`error`): `// ... rest unchanged`, `// ... existing code ...`, `# ... rest of implementation` — механический сигнал того, что агент оборвал код (0% FPR по бенчмарку `stopslop`).
  - `integrity/chat-leak` (`error`): утекший preamble чат-ассистента (`Certainly! Here's the updated...`) и голые Markdown-фенсы ```` ``` ```` внутри файлов кода.
  - `integrity/placeholder-secret` (`error`): `YOUR_API_KEY`, `REPLACE_ME_SECRET`, `sk-...`-заглушки, `example.com/api` вне тест-фикстур.
  - `integrity/baseline-growth` (`error` в `--diff`/`--staged`): ловит добавление новых записей в чужие baseline-файлы (`stop-ai-slop.baseline.txt`, `.eslint-baseline*`, `phpstan-baseline.neon`, `mypy-baseline*`, `detekt-baseline.xml`) в одном диффе с продуктовым кодом.
  - `integrity/mock-only-test` (`warning`): тест мокает модули (`vi.mock`/`jest.mock`/`unittest.mock.patch`) и проверяет только вызовы моков (`toHaveBeenCalled*`) без проверки реального поведения.
- **Улучшения UX и безопасности харнесса:**
  - Санитизация интерполированного кода в `--format agent` / `--pre-tool` (одна строка, max 80 символов — защита от prompt injection).
  - `--report-unused-ignores`: поиск мёртвых директив `stop-ai-slop-ignore-*`, которые больше ничего не подавляют.
  - Полный охват `integrityDiffs` в `skill/scripts/gen-oracle.mjs --diff-bin`.
  - Закрытие R0.1–R0.5 (dogfood-долг `skill/scripts/src/`, `skill/scripts/selftest.mjs`, `skill/scripts/src/git.mjs`, релиз `v3.0.0`).

**Exit Gate v3.1:** `precision >= 98%` на наборе чистых OSS-репозиториев («regression test for silence»); `--self-test`, `--detbench`, `check-coship`, все 7 генераторов и `--arch skill/scripts/src` зелёные (0 ошибок и 0 legacy-варнингов).

---

### Фаза 2 — v3.2: Слой L6 `--ui` (Детерминированный Anti-Slop Design Gate) `[P1]`

Новый независимый слой для `.html`, `.htm`, `.css`, `.scss`, `.jsx`, `.tsx`, `.vue`, `.svelte`, `.astro`, `.svg` — **100% оффлайн, без LLM, без headless-браузера в базовом режиме**:

- **CLI:** `stop-ai-slop --ui [paths...] [--staged | --diff <ref>] [--format agent|text|json|sarif]` (и подключение в `--harness` по конфигу или автодетекту фронтенд-файлов).
- **Правила namespace `ui/*`:**
  - `ui/wcag-contrast` (`error` / `warning`): парсинг пар `color` + `background(-color)` в одном CSS-блоке/Tailwind-классах и расчёт контраста WCAG 2.1 AA по формуле относительной яркости (с boundary-тестами `3.03` vs `2.99` и `4.51` vs `4.49`).
  - `ui/motion-perf` (`error`): `transition: all`, анимация layout-свойств (`width`, `height`, `top`, `left`, `margin`, `padding`), `will-change: all`.
  - `ui/a11y-basics` (`error`): `<img>` без `alt`, `<html>` без `lang`, `outline: none` / `outline: 0` без `:focus-visible`, мелкий body-текст (`< 11px`).
  - `ui/placeholder-asset` (`error`): `lorem ipsum`, placeholder-сервисы (`picsum.photos`, `pravatar.cc`, `via.placeholder.com`, `placehold.co`), пустой `src=""`.
  - `ui/ai-visual-tells` (`warning`, с opt-out): градиентный текст (`background-clip: text`), Tailwind purple/indigo wash, `border-left` акцентная полоска на карточках, вложенные карточки (`nested-cards`), bounce cubic-bezier (`> 1` overshoot), тяжёлый неоновый `dark-glow`, карточки с `border-radius >= 40px`, emoji вместо иконки.
  - `ui/copy-slop` (`warning`): «Oops! Something went wrong», фейковые бейджи `LIVE 09:41`, шаблонные метрики (`99.9%`, `10x`, `trusted by thousands`), benefit-speak («Elevate», «Supercharge», «Seamlessly»).
- **Защита от ложных срабатываний на фирменный стиль:**
  - Локальный opt-out прямо в разметке/CSS: `data-slop-allow="ui/ai-visual-tells"` и `--slop-allow: ui/ai-visual-tells`.
  - Проектные бренд-waivers в `.stop-ai-slop.yaml`: `uiAllowTokens` (например, разрешить фирменный фиолетовый или шрифт `Inter` с указанием `reason`, как в `impeccable` и `ux-skill`).
  - Учёт code-fences и документационных примеров (урок из `carve-harness` PR #84).

**Exit Gate v3.2:** отдельный UI-корпус позитивных/негативных фикстур + boundary-тесты WCAG + 0 ложных `error` на 3 реальных дизайн-системах; кейсы добавлены в `tests/oracle/v2-oracle.json`.

---

### Фаза 3 — v3.3: Слой L7 `--prose` (Docs, PR, RU Канцелярит) + L8 (Эпистемика и Anti-Sycophancy) `[P1]`

Две взаимодополняющие ветки: детерминированный линтер исходящих текстов + механическая проверка честности агента на границе сессии.

- **L7: `--prose` (детерминированный сканер README, `docs/*.md`, PR-описаний, commit-сообщений — EN + RU):**
  - `prose/diff-anchored-doc` (`warning`): наррация диффа в документации вне `CHANGELOG.md` / migration guides («was refactored to replace», «ранее этот модуль делал»).
  - `prose/ai-rhetoric` (`warning`):
    - EN: binary contrast (`It's not X. It's Y.`), throat-clearing (`Here's the thing`, `Let's delve into`), fake-profound closers, unsourced weasel attribution (`studies show` без ссылки), 3+ подряд `- **Term**: ...` списки.
    - RU (по мотивам `humanizer-ru` и `ru-text`): канцелярит («стоит отметить, что данный», «в рамках реализации», «ключевым аспектом является»), триады-отрицания («это не просто X, это Y»), кальки, злоупотребление длинным тире.
  - `prose/rhythm-monotony` (`warning`, opt-in, от 150+ слов): детерминированная статистика без LLM — коэффициент вариации длины предложений (CV), 3+ симметричных абзаца подряд, низкая DEFLATE-энтропия повторов.
  - `prose/pr-slop` (`--prose --pr-body <file>` / `--commit-msg <file>`): проверка PR/коммитов (эмодзи-стена, отсутствие ссылок на реальные пути диффа, превышение лимита шаблонной воды).
  - **Защита авторского голоса:** секция `proseProtectTerms` в `.stop-ai-slop.yaml` (аналог `protect-list`), пропуск code-блоков, цитат и frontmatter.
- **L8: Эпистемика, Anti-Sycophancy и Anti-Context-Rot (хуки + компаньон-скиллы):**
  - **Механический Stop-hook (`--stop-check`, ставится через `--install-hooks --epistemic`):**
    - Читает ответ агента + локальный audit-лог сессии (`stop-ai-slop` + команды запуска тестов).
    - Если агент пишет «готово / тесты проходят / всё исправлено / verified», но после последнего `Edit`/`Write` в этой сессии **не было ни одного прогона проверок** — хук возвращает предупреждение/блок с требованием приложить реальный вывод команды (*«Receipts, not vibes»*).
    - Ловит рефлекторное подхалимство в первой строке ответа («You're absolutely right!», «Отличное замечание!» без проверки фактов).
  - **Опциональный UserPromptSubmit-hook (`--prompt-guard`):** при подтверждающих ловушках в промпте пользователя («так ведь правильно?») добавляет системный хинт «сначала проверь слабые места и контрпримеры».
  - **Модульные компаньон-скиллы** (подключаются по выбору, не раздувают базовый `skill/SKILL.md`):
    - *Thinking & Anti-Sycophancy:* verdict-first, явные уровни уверенности (`certain/likely/uncertain/unknown`), шкала Rebuttal Scoring 1–5 (уступать только при новых доказательствах), фреймворки Premortem / Inversion / First Principles / Red Team, `IRON RULE`-якоря против context rot в длинных сессиях.
    - *Design Brief:* разделение `PRODUCT.md` и `DESIGN.md`, запрет one-shot для ключевых экранов (3–5 контрастных направлений до финализации).
    - *Safe Code Cleanup:* 3 железных правила из `code-humanizer` (не менять поведение, без тестов только report, один класс паттернов на коммит).

**Exit Gate v3.3:** `--prose` калиброван на реальных EN+RU README/доках (`0` ложных срабатываний на `README.md`, `README.ru.md` и `docs/` самого `stop-ai-slop`); `--stop-check` покрыт интеграционными тестами в `skill/scripts/selftest/checks/`.

---

### Фаза 4 — v3.4: Продвинутая архитектура, Type Discipline и Тренд качества `[P2]`

Подготовка семантической базы, которую затем ускорит Rust/tree-sitter ядро:

- `arch/forbidden-capability` (`error` по конфигу в `.stop-ai-slop.yaml`): декларативный запрет возможностей по слоям (например, `process.env`, `fs`, `fetch`, прямой SQL в `src/domain/**`).
- `arch/copy-paste-drift` (`warning`): расширение `skill/scripts/src/clone/checks.mjs` — ловить *почти-клоны* (отличие ровно в 1–2 токенах/строках внутри похожего блока), что часто указывает на забытый фикс во второй копии.
- `arch/hotspot-rot` (`warning`, opt-in `--hotspots`): корреляция `git log` churn за N дней с ростом SLOC / вложенности (выявляет файлы, которые агенты бесконечно «докручивают» вместо декомпозиции).
- `integrity/type-escape-chain` (`error` / `warning`): TS `as unknown as T`, `as any`, цепочки кастов без `// SAFETY: <инвариант>`, Python `cast(Any, ...)` и немотивированные `Any`-параметры на границах модулей (в духе `dmmulroy/anti-slop` и `TinyFrontier/anti-slop-py`).
- `drift/broken-doc-ref` v2: проверка не только путей файлов и `npm run` скриптов, но и Markdown-якорей (`file.md#anchor`) и упоминаемых CLI-флагов (`--nonexistent-flag`).
- `--trend`: локальная история метрик по коммитам (без сети и телеметрии) — число находок по слоям, clone density %, SLOC-распределение.
- **Silence Benchmark Suite:** автоматический прогон всех правил на эталонной выборке чистых человеческих OSS-репозиториев в CI (гарантия отсутствия дрейфа FP).

---

### Фаза 5 — v4.0: Нативное Rust-ядро, Layer 5 Deep Type Graph и Дистрибуция `[P2–P3]`

Полная реализация плана из `docs/RUST_MIGRATION.md` (требует окружение с `rustc`/`cargo` и `crates.io`):

- **Rust M1–M2:** `slop-core`, `slop-integrity`, `slop-drift`, `slop-format`, `slop-cli` (включая MCP stdio и `--pre-tool` с холодным стартом `< 10 ms`) — 100% паритет по `gen-oracle.mjs --diff-bin`.
- **Rust M3 — Layer 5 Deep Type Graph (`tree-sitter` + `oxc_resolver` + `rayon`):**
  - `arch/type-tangle`: циклы между типами/интерфейсами через несколько файлов.
  - `arch/field-leak`: протечка внутренних полей/DTO между слоями и модульными границами.
  - `arch/shallow-module` / `arch/single-use-abstraction` / `arch/empty-wrapper`: детекция бесполезных прослоек (класс/обёртка пробрасывает вызовы 1:1 в единственного коллаборатора; интерфейс с 1 реализацией и 1 вызовом).
  - Полноценный `--arch` и AST Type-2/Type-3 клон-детектор для TS/JS, Python, Go, Rust, **Kotlin, Java, C/C++**.
  - Портирование L6 (`--ui`) и L7 (`--prose`) в Rust-крейты.
- **Rust M4 — Дистрибуция:**
  - Платформенные npm-пакеты в `optionalDependencies` (`linux-x64`, `linux-arm64`, `darwin-arm64`, `darwin-x64`, `win32-x64`) + прозрачный fallback на zero-dep `skill/scripts/scan.mjs`.
  - Совместимость с экосистемой `npx skills add WhiteBite/stop-ai-slop` (формат `skills.sh`).
  - Обновление `action.yml` (пресет `pr-triage` для защиты open-source мейнтейнеров от slop-PR).

---

## 4. Осознанно НЕ берём (Kill List)

Чтобы `stop-ai-slop` не превратился в шумный комбайн:

1. **LLM-as-a-Judge внутри CLI-сканера.** Любой сетевой или модельный вызов убивает детерминизм, скорость хука, приватность исходников и нулевую стоимость прогона.
2. **«Детектор авторства ИИ» («вероятность 84%, что это написал ChatGPT»).** Статистически ненадёжно, ломает доверие в команде и даёт ложные обвинения. Мы проверяем **конкретные инженерные, дизайн- и текстовые дефекты**, вне зависимости от того, кто их написал.
3. **Эвристики с precision `< 90%` в блокирующих гейтах.** Любое новое правило без доказанного низкого FPR на живом человеческом коде не попадает в `error` по умолчанию.
4. **Дублирование базовых линтеров и форматтеров.** Синтаксис и стиль принадлежат `oxlint`, `ruff`, `clippy`, `biome`, `detekt`. `stop-ai-slop` закрывает именно **слепые зоны агентной разработки**: наррация, обход проверок, распад архитектуры, галлюцинации ссылок, визуальный/текстовый слоп и эпистемическая нечестность.
5. **Слепое переписывание прозы без защиты смысла.** Никаких авто-переписываний документации, которые способны подменить числа, оговорки или авторский голос (урок *editing distortions*).

---

## 5. Приоритетная последовательность (сводка)

| Порядок | Версия | Главный результат для пользователя |
| --- | --- | --- |
| **1** | `v3.0.0` + `v3.1` | Чистый релиз v3, закрытый dogfood-долг, защита от prompt-injection, `--report-unused-ignores`, L2 артефакты чата (`elision-comment`, `chat-leak`, `placeholder-secret`, `baseline-growth`) |
| **2** | `v3.2` | Детерминированный `--ui` гейт (WCAG-математика, motion/a11y/visual/copy slop + `DESIGN.md` waivers) без LLM |
| **3** | `v3.3` | Детерминированный `--prose` (EN+RU канцелярит, diff-anchored docs, ритм, PR-гейт) + механический Stop-hook `--stop-check` («Receipts, not vibes») + модульные скиллы мышления и анти-подхалимства |
| **4** | `v3.4` | `arch/forbidden-capability`, `arch/copy-paste-drift`, `arch/hotspot-rot`, `integrity/type-escape-chain`, `--trend`, Silence Benchmark Suite |
| **5** | `v4.0` | Нативное Rust-ядро (`< 10 ms` хуки, `tree-sitter` + `oxc_resolver`), Layer 5 Deep Type Graph (`type-tangle`, `field-leak`, `shallow-module`), `optionalDependencies` + `skills.sh` |
