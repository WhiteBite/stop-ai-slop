# ULTIMATE PLAN v2 — stop-ai-slop next generation

Синтез 6 исследовательских волн (30 агентов) + 3 hostile critic-агента.
Отличие v2 от v1: применены все находки критиков — scope-фильтр, честная
себестоимость parity, FP-математика, drift-механика, QA-контракт.
Ничего не выкинуто: всё имеет волну или явный триггер входа.

## Часть 0. Стратегическая ревизия (шаг, предшествующий всему)

STRATEGY.md (2026-05) установила freeze: «no new rules, layers, adapters».
Эта сессия — новое решение decision owner'а: мандат на расширение по результатам
6-волновой разведки. **Первый коммит программы — правка STRATEGY.md**: freeze
снимается с формулировкой «expansion resumes under the discipline below».

Дисциплина расширения (binding, вместо голого freeze):

### D1. LLM-signature фильтр — ворота каждого правила
Вопрос: «вызовет ли это срабатывание код внимательного человека без LLM?»
Если да — правило вне скоупа, независимо от FP-rate. Мы не axe/biome/eslint-bundle.
Исключение: security/integrity правила существующего слоя (они уже оправданы).

### D2. Per-rule acceptance contract (детерминированный merge-gate)
Каждое новое правило обязано иметь, ДО мержа:
- ≥3 positive fixtures, ≥5 negative fixtures включая ≥2 adversarial near-miss
- bench cohort delta = 0 на человеческом корпусе
- severity warning/advisory при рождении; promote-to-error одной правилой за раз
  с per-rule precision evidence (существующая полиси V3_SPEC 95% bar)
- regeneration всех затронутых генераторов, 65 checks зелёные
Reviewer-циклы агентов — advisory поверх этого контракта, не замена (LLM-reviewer
F1 0.22-0.38; «цикл до нуля» каплю 3 итерациями, дальше эскалация).

### D3. Parity-deferred tier (экономика портирования)
Новые экспериментальные правила живут JS-only и НЕ входят в rule-catalog.json /
Rust / Kotlin до промоушна. Промоушн = полный parity-налог одной правилой за раз.
Иначе 80 правил × triple-port = 400-800 часов sync — программа умирает на конвейере.
detekt остаётся maintenance-only canary согласно STRATEGY — новые слои туда
не портятся вообще до cutover-решения.

### D4. Marker TTL / drift-механика
Каждый phrase-маркер получает `introduced:`/`lastConfirmed:` метадату.
Audit-log собирает per-rule hit-count. Маркер без подтверждения на свежем корпусе
N=6 месяцев → auto-demote в experimental → удаление. AGENTS.md уже предписывает
удалять мёртвые словари — этот механизм делает предписание исполнимым.

### D5. Noise budget (Tricorder-совместимый)
Aggregate FP — смерть продукта. Контракт: findings-per-10kLOC по живым репо
(не только pinned corpus) измеряется bench-прогоном; правила, превышающие бюджет,
demote. Per-file finding cap с агрегацией «+N similar» — против спам-эффекта
одного слопного файла (badge-wall + emoji + stock-headings на одном README).

### D6. Порядок по evidence, не по каталогу
Comment-slop — территория нашей монополии (181/181 vs 5-8 у ближайшего).
Дополнительные comment-правила — оттачивание побеждённого. Новая ценность:
test-slop (15-30% AI-тестов hollow — документировано, никто не закрывает).

## Часть 1. Волны исполнения (в порядке)

### P0 — Governance groundwork (инфраструктура до любых правил)
1. Ревизия STRATEGY.md (снятие freeze под дисциплиной D1-D6).
2. Co-ship extension: DETECTOR_SEMANTICS += src/layers/**, src/arch/** —
   сейчас гейт слеп к регрессам маскинга через layers+ baseline.
3. `experimental` флаг в RULES-метаданных (одна ось, НЕ tier-ladder:
   tier×severity×confidence = score-модель ступенями — отклонено критикой).
4. Parity-deferred инфраструктура: exemption в rule-catalog для experimental.
5. Fixture-per-rule рефактор selftest (монолитные core-part{1,2,3} не масштабируются
   на +N правил).
6. RULES version stamp (нужен для кэш-ключей и bench-атрибуции).
7. Baseline migration полиси: rename=новый id+deprecated алиас; формат v3
   отдельным PR (НЕ в одном диффе с detector-правками — co-ship).

### P1 — Security hardening гейта (W0)
Единственная волна, где цена ошибки — компрометация агента пользователя.
1. Санитизация f.rel во всех выводах (report.mjs:299,321,355, rdjson).
2. Data-boundary маркеры + полиси-строка вокруг цитируемого контента.
3. Injection-фильтр сниппетов → `[redacted]` (FP безболезненны: сниппет — подсказка).
4. Санитизация warnings details + UI-layer контента (render/console/innerText).
5. **Contract for future fields**: любое новое поле вывода проходит sanitize
   по умолчанию (иначе agent-формат в P3 заново откроет injection surface).
6. Adversarial fixtures: selftest/checks/injection.mjs + tests/fixtures/injection/:
   snippet-payloads, filename-payloads, unicode-обфускация, fake gate directives.
7. ReDoS-аудит regex (fuzz-fixtures, wall-time asserts).
8. Лимиты: байт-кап на scanned file, таймауты MCP callTool.
9. Trust boundary в README/AGENTS.

### P2 — Distribution-lite (дни, не волна — окно first-mover закрывается)
Приоры агентов липкие (98% повторяемость рекомендаций); сломанный install =
агент больше не рекомендует. Нельзя ждать конца feature-программы.
1. skills.sh: SKILL.md thin wrapper + description под триггерные фразы.
2. Claude plugin directory: .claude-plugin/plugin.json + claude plugin validate.
   (selftest уже проверяет манифест — расширить, не создавать).
3. MCP Registry server.json (io.github namespace).
4. llms.txt полный стек + markdown-твины.
5. npx smoke-test matrix: install-path безупречен на всех входах.
6. npm namespace squatting вариантов; никаких postinstall.
7. OpenSSF badge + SECURITY.md + SBOM; awesome-листы PR.
Отложено за триггером «первые внешние пользователи»: OpenAI ZIP, cursor.directory,
Console.dev, демо-видео.

### P3 — Trust core (retention-механика)
1. Coverage-отчёт во всех форматах — по ОБЛАСТИ сканирования, не по правилам
   (diff-scope узок по дизайну; «checked X rules over N lines of M files»,
   никогда голое «0 findings»).
2. Content-keyed dedup в diff-режиме (до любых новых правил — иначе их
   bench-дельты неатрибутируемы).
3. Agent-optimized error messages: стабильный именованный тип + typed suggestion
   + echo offending PATTERN (не дословная цитата — feedback-inversion 6%→54%)
   + явный запрет suppression-обхода. Никогда не выводить матчер verbatim
   (публичный RULES = эвазион-мануал; не усугублять в сообщениях).
4. custom-rule в конфиге (пользовательские banned-фразы, дёшево).
5. SARIF уже есть — расширение coverage в SARIF.
Отложено: rule groups алиасы, severity-ladder — нет доказанного спроса.

### P4 — Test-slop layer (ФЛАГМАН — единственный новый рынок)
15-30% AI-тестов hollow (204k-выборка), моки 36% vs 26%, coverage theater —
главная документированная боль 2026. Конкуренты: фрагментированные одноязычные
постфактум-сканеры. Ниша: write-time + multi-language + unified gate.
Архитектурная рамка (feasibility-фиксы применены):
- Новый слой src/layers/test/ — scan-only сперва; write-time подключение ТОЛЬКО
  после измерения латентности (<50мс p95 бюджет hook).
- Движок: regex+indent структурный анализ (не полу-парсер!): test-block extraction
  по callee-set + indent/баланс скобок; двухпроходный helpers-that-assert set.
- Parity-deferred: JS-only experimental до промоушна; Rust/Kotlin — не портим
  (detekt maintenance-only). Oracle-фикстуры вместо полного parity.
Правила (все warning при рождении, D2-контракт, FP-гварды из extraction):
1. tautology: expect(x).toBe(x), expect(true).toBe(true), assert True —
   включая local-const-echo (const x = 5; expect(x).toBe(5)).
2. no-assertion: тело без assert + oracle (TL getBy*/findBy* обязательно —
   доминирующий стиль; verification-name helpers; crash-regression downgrade).
3. sole-weak-assertion: все ассерты ∈ {toBeDefined, toBeTruthy, not.toBeNull}.
4. bare-expect: expect(x) без вызванного матчера (zod: 36 реальных случаев).
5. mocked-subject: vi.mock('./cart') в cart.test.ts — флагман AI-паттерна.
6. swallowed-assertion: expects только в catch (expect.assertions(n) → clean).
7. unawaited-assertion: .resolves/.rejects без await/return (stored-promise exempt).
8. focused-test: .only/fit/fdescribe (comment-strip обязателен).
9. fixed-sleep: sleep(N) литерал в тесте (polling-loop exempt).
10. snapshot-only: advisory.
Framework-detection: callee-set it|test|describe|context|specify|suite + modifiers;
test-file globs; Python def test_* + class Test*.
Ключевые FP-fixtures обязательны: expect.assertions в try, literal-array for..of,
stored promise, numpy traceback-collection, @given/hypothesis, benchmark,
assert cond, "msg" без скобок.
Java — не наш рынок (tsDetect territory).

### P5 — Comment/prose-lite (только zero-FP LLM-сигнатуры)
> **RETRACTION (hostile review, 2026-12):** рамка «zero-FP LLM-сигнатуры» в заголовке
> и п.7 опровергнута hostile review и снята. Announcement-заголовки существуют в
> человеческих tutorial-README с 2018 и раньше, shell-noun copula — в инженерных
> текстах 2013 и раньше; ни одно P5-правило не является zero-FP LLM-сигнатурой.
> Актуальное позиционирование: candidate-style/advisory сигналы с documented
> evasion surface и unvalidated-on-external-corpus precision, experimental
> навсегда (TECH_DEBT, секция P5). Текст ниже сохранён как исторический план,
> а не как действующая характеристика правил.
D1-фильтр применён: человеческий внимательный код не должен триггерить.
1. elision `// ...rest unchanged` — zero-FP механический артефакт.
2. AI-attribution «Generated by» / chat-preamble «Certainly! Here's» в файлах.
3. hedge-language: «should work», «hopefully», «not sure why» — с корпусной калибровкой.
4. CVE/GHSA-exempt в ticket-ref (bugfix существующего).
5. Directive skip-list централизованный (ts/eslint/coverage/pure/webpack).
6. Whitelist префиксов SAFETY:/Wire format: (снижает FP существующих).
7. EN prose zero-FP из vale-ai-tells: ClosingPleasantries, AnnouncementHeadings
   (heading-scope), ShellNounCopula строгие формы, MicDrop строгие формы.
8. README-structural: badge-wall (>4), bold-label-bullets >=3, stock-headings —
   filetype-scoped, threshold-based, advisory.
Вычеркнуто критикой: backtick-маскировка (уже есть blankQuotedSpans), --diff
(уже есть), unused-suppression (существует integrity/unused-ignores).
Отложено за триггером «спрос пользователей на языке»: ZH/KO/VI/DE пакеты
(собственный TECH_DEBT триггер; некалибруемо без носителей — контрафакт).
Diff-aware PR-checks (CoT-leak, test-claims) — отдельная поверхность входов
(PR-body/commit), НЕ comment-rules: вынесено в P8-evidence.

### P6 — Anti-gaming-lite
1. reasonIsWeak++: placeholder-словарь + restatement-чек (токены reason vs
   suppressed-строки) — «adapter shape matches at runtime» класс.
2. Deny-список hook-bypass в pre-tool-supervisor: --no-verify, -n, HUSKY=0,
   LEFTHOOK=0/EXCLUDE, SKIP=, core.hooksPath, edits хуков. (chock.sh каталог;
   guard, матчащий только --no-verify, ловит 2 из 8 форм обхода).
3. expiring-directive: reason с (expires DATE) — аудиторский вопрос заодно.
4. checker-gaming детект в UI-слое: ветвление на navigator.webdriver/HeadlessChrome.
Вычеркнуто: in-toto receipts (STRATEGY уже убила v2 за «no external consumer»;
unsigned statement = театр). Audit-log hit-count — в P8.

### P7 — Per-rule drip-feed (по одному через promotion-gate, не пачками)
Каждое — отдельный мини-PR с D2-контрактом. Порядок по LLM-signature силе:
1. error-handling: Go log-and-continue (никто не ловит; whitespace).
2. error-handling: catch=только-log мультиязычно.
3. error-handling: uniformly-hollow-handlers мета-правило (silent-killers:
   50-100% LLM handlers небезопасны — чистая LLM-сигнатура).
4. config: compose-obsolete-version (~100% precision, obsolete официально).
5. config: chmod 777/a+rwx.
6. config: gha-dangerous-trigger, template-injection (hackerbot-claw инциденты).
7. SQL: интерполяция в SQL-литерале (Copilot >50% sqli — сильнейшая сигнатура).
8. SQL: destructive DDL в migration-путях.
9. deps/unresolved-import: offline local-resolve WARN (не «hallucinated»!).
   Разрешение расхождения с реализацией (2026-12): shipped `drift/unresolved-import`
   уже живёт на severity error и это оставлено как есть — находки детерминированно
   build-breaking (несуществующий файл / необъявленный пакет), а FP-класс расхождения
   import↔distribution имён (PIL/pillow, yaml/pyyaml, cv2/opencv-python,
   sklearn/scikit-learn, bs4/beautifulsoup4, dateutil/python-dateutil) закрыт curated
   mapping в `src/drift/checks.mjs`, а не понижением severity. WARN-посев из D2
   относится к будущим drip-feed кандидатам, не к уже промоутнутому правилу с
   triple-port parity (Rust/schema/oracle).
10. perf: heavy-barrel-import (lodash CJS, import * из icon-libs — байты, не мс).
11. UI: button-без-type-в-форме, required-aria-props, aria-label-на-статике,
    dialog-без-name — 3-4 правила прошедших D1 (решить по bench).
Вычеркнуто D1-фильтром: marquee/blink (антиквариат, не слоп), mixed-content,
document.write, meta-refresh, sequential-await (vscode отключил как шумное),
re-render rules, accessKey, SELECT * (легитимен слишком часто).

### P8 — Evidence/trust assets (дефензибельный ров — нельзя скопировать git-clone)
Правила копируемы за день; калиброванные корпуса и trust — нет.
1. Audit-log hit-count per rule (кормит D4 decay-механику).
2. Публичные bench metrics в changelog (stopslop-дисциплина).
3. Noise-budget measurement на живых репо (D5) — bench расширение.
4. Diff-aware PR/commit checks (CoT-leak, test-claims, files-changed пересказ) —
   новая поверхность входов; white space, никто не делает.
5. Смешанные-локали scoping: per-locale rule relevance метаданные.
6. Эксперимент «slop fan-out через N сабагентов с гейтом и без» — доказательство
   multi-agent гипотезы ДО любого multi-agent enforcement.
7. Red-team волна: обход свежих правил агентами; survivors → promote candidates.

### P9 — Enforcement surfaces (только высокий ROI, остальное по триггеру)
1. Codex CLI hooks.json (быстрорастущий клиент, дёшево).
2. merge_group в GHA-шаблон + правильный diff-base (base_sha ловушка).
3. Stop-gate финальный чек там где харнессы имеют stop.
По триггеру «спрос/подтверждённое использование»: Cursor native hooks migration,
Windsurf/Junie, --lsp, PostToolBatch, SubagentStop handoff gate
(последний — только после эксперимента P8.6).

### P10 — Performance (по измеренному триггеру, не по плану)
1. Native binary hook-path: bottleneck измерен — Git subprocess, НЕ Rust.
   Реальная работа: устранение subprocess (libgit2 или in-process diff),
   не «сделать Rust быстрее».
2. MCP daemon warm-path (уже существует --mcp — документировать).
3. Кэш — только когда Rust full-scan >5с И не покрывается diff-scope.
   Ключи: content-hash+RULES version+config hash; hash при чтении.

## Приложение A. Валидаторские поправки (binding, финальная валидация)

1. Rule-ids СТАБИЛЬНЫ сквозь промоушн: experimental→promoted меняет только метаданту,
   никогда id — baseline-fingerprint (sha256 от rule-id) не инвалидируется, миграция
   не нужна. Renames — только через deprecated-alias (отдельная полиси).
2. Experimental-ось ЕДИНАЯ для RULES-таблицы и src/layers/*/rules-*.mjs — один механизм,
   иначе D3 неприменим к test-slop слою.
3. P4 обязателен unextracted-coverage: файл в test-glob с 0 извлечёнными тест-блоками
   → счётчик «unextracted» в coverage-отчёте; «checked N files» без этого — ложное
   покрытие (предсказанный провал кастомных раннеров).
4. До первого нового правила (P5) — release-protocol для существующих пользователей:
   новые warning-находки на старом коде + инструкция auto-grandfather через baseline-regen
   в release notes каждого релиза с новыми правилами.
5. D5 noise budget требует чисел до invocation: целевое значение findings/10kLOC и
   состав живой репо-когорты фиксируются в P8.3. D4 hit-count: источник — opt-in
   audit-log пользовательских CI (не телеметрия; агрегируется вручную из issues/репортов).
6. Demote промоутированного правила → процедура удаления Rust/Kotlin портов в том же PR,
   иначе порты-зомби.
7. P6 deny-список — partial mitigation (обходим git -c/env-формами), документировать как
   фрикшн, не гарантию.
8. P3.3: «echo offending PATTERN» означает id правила + класс паттерна, НЕ verbatim-строку;
   verbatim только в human/CI форматах.

## Часть 2. Deferred-with-triggers (в плане, не выкинуто)
Каждый пункт активируется конкретным событием, не забвением:

| Что | Триггер |
|---|---|
| slop-bench публичный benchmark | >=3 внешних команды используют гейт в CI; co-governance требует согласия конкурентов — без него вендорский метрик |
| Compliance features (SOC2 mapping, --require-trailer, audit-evidence) | первый inbound enterprise-вопрос/security questionnaire |
| Multilingual ZH/KO/VI/DE пакеты | пользователи на этих языках (issue/спрос); калибровка носителем обязательна |
| CDP hardening полный (pipe, realpath, freeze) | подтверждённое использование render-слоя вне dogfood; флакинess в проде |
| Multi-agent enforcement | эксперимент P8.6 доказал amplification |
| --lsp режим | запросы пользователей; Gleaner/problem-matcher уже даёт часть канала бесплатно |
| Offline explain/reference pack | после стабилизации правил (ref: поля в RULES) |
| UI render-правила расширение | аналогично CDP |
| GitLab/Bitbucket/Azure docs | спрос |
| Native cold-start полный | после P10.1 результата |

## Часть 3. Ограничения архитектуры (задокументировать)
- Сигнатурный детектор обходится семантико-сохраняющими трансформациями —
  ловим небрежность, не атаку. Структурные правила (тесты, handlers) ценнее
  phrase-маркеров именно потому, что их обход = написание настоящего кода.
- Хук — фрикшн; CI re-scan на PR diff — реальная граница.
- LLM-ревью не enforcement (F1 0.22-0.38); reviewer-циклы advisory.
- Harness-native endgame: если харнессы встроят comment-gating, ров =
  bench-корпуса + trust + новые слои (test-slop), не regex-list.
