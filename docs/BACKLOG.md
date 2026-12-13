# Backlog: референсы, native и выпуск

Это рабочий список задач ветки, а не объявление релиза. Выполняем несколько
связанных задач за волну; отмечаем `[x]` только после кода/документации и
проверок, а не по наличию плана. Внешние интеграции и платформы считаются
подтверждёнными только при наличии конкретного прогона. Подробные текущие
ограничения: `docs/V4_REMAINING.md`; исследовательская карта: `docs/ROADMAP.md`.

## Волны

- **Волна 115 — закрытие отложенного аудита:** scan-core — все 4
  пайплайна (scanFiles/scanFilesCached/diff/pre-tool config) на общих
  scanFileText/scanProfile/generatedVisible/scanRel; rel-ключи
  унифицированы на toRelPhysical (Windows 8.3/symlink фикс);
  selftest/checks/scan-core.mjs. MCP — 92-кейсовый parity-корпус
  Node↔Rust (tests/mcp/parity), найдены и пофикшены расхождения текстов
  ошибок и baseline I/O. Config — Rust warn-and-ignore на unknown
  ключи (Node parity), known-unsupported по-прежнему fail-closed.
  Rust — stdin-path baseline file-scope (SEC-F5 parity), safe-write:
  entropy temp names, Windows metadata+bytes compare, portable open
  fallback, receipt dedup. Hooks — Cursor versioned-flat адаптер,
  PAYLOAD_DIALECTS таблица + pinning-тест, предупреждение при
  устаревших режимах в чужом hooks.json. Классификаторы комментариев
  уже унифицированы в волне 114.

- **Волна 114 — аудит-девять-зон и закрытие находок:** полный архитектурный
  аудит 8 зон (engine, ops, rust, tests, security, docs, CI, distribution).
  Security: привязка личности верификатора к ключу в trusted receipt +
  флаги --expect-verifier/--expect-key-id; закрыты suppression-обходы
  (arch substring-bypass, unsuppressible zero-width/bidi, rules-backdoor
  self-suppression) в JS/Rust/Kotlin; baseline fp scoped per-file в
  stdin-path. Rust: порт assert_safe_regex_source (ReDoS parity),
  strip_comment_marker унифицирован, dry-run stdout parity (19 кейсов).
  Ops: cmdInstall crash без git, дедуп file-state примитивов, doctor
  plugin/.js. Generated: единый gitattr glob-матчер для prod/тестов/
  фикстур. CI: quality-corpus стал реальным гейтом (score --check,
  build-corpus --check), check-test-ci.mjs инвентарь тестов, permissions/
  timeouts, native security на win/mac. Остаток: унификация
  классификаторов, scan-core, MCP parity, publish verify, docs-волна.

- **Волна 113 — закрытие backlog-волн subagent-разработкой:** SEC-01 —
  v2 trusted-receipt протокол (Ed25519, canonical JSON, keyring
  rotation/revocation, O_EXCL challenge store, CLI --attest*/--dev-keygen,
  Node-only; docs/RECEIPT_TRUST.md, tests/receipt/trusted.mjs). SEC-02 —
  ownership-aware --uninstall (только свой контент, чужое сохраняется) +
  sweepStaleTemps после прерванной установки (tests/harness-install/
  {uninstall,temp-recovery}.mjs, docs/HARNESS_SUPPORT.md). SEC-03 —
  ReDoS-фикс: враждебный .stop-ai-slop.yaml мог вешать сканер;
  assertSafeRegexSource + линейный NFA glob-matcher (330 parity-кейсов,
  tests/config/patterns.mjs). NATIVE-02 — полный порт --fix в Rust
  (9 правил, byte-identical на 17 differential-кейсах, wired в CI;
  BOM/CRLF паритет config/pre_tool). QUAL-02 — orphan-sweep
  mutation-workspace (owner-файл pid 0600, dead-pid-only; Node+Rust,
  tests/mutation/orphans.mjs). QUAL-01 — tests/quality-corpus: 166
  размеченных записей, train/holdout, корпусное согласие P=93.5% R=100%
  FPR=7.5% на Node (не production-метрики);
  найден и исправлен FN section-divider в <!-- -->. Остаток —
  production key custody (SEC-01), INT-01/MCP-01 клиенты, REL-02
  платформы, PERF-01 холодные машины.

- **Волна 112 — частичный rollback installer:** SEC-02s — при сбое между
  записями applyInstallPlans восстанавливает уже опубликованные файлы:
  изменённые возвращаются к исходным байтам и режиму, созданные удаляются;
  файлы, тронутые другими процессами после нашей записи, не перезаписываются
  и попадают в список unrestored. `writeStableFileBytes` сохраняет байты
  без UTF-8 round-trip. Rollback остаётся best-effort, не транзакцией.
  Тест `tests/harness-install/install-rollback.mjs`.

- **Волна 111 — декларации интеграций:** REG-01 — общие стратегии, события,
  режимы и проверка registry для installer, doctor и документации.

- **Волна 110 — triage native CLI:** NATIVE-01 — явная таблица всех Node CLI
  flags, отказ direct native от неподдерживаемых режимов и тесты альтернатив.

- **Волна 109 — состояние MCP-сессии:** MCP-01e — Node/native требуют
  успешный initialize и уведомление готовности до вызова инструментов.

- **Волна 108 — коды запуска mutation:** QUAL-02h — Node/native отказывают
  при неоднозначных shell exit 126/127 вместо ложного зачёта убитого мутанта.

- **Волна 107 — Git attributes preflight:** SEC-03ap — проверка root,
  info и вложенных attributes до Node/native Git diff и mutation selection.

- **Волна 106 — native nested metadata fail-closed:** SEC-03ao — bounded
  снимки, кэш и распространение ошибок в сканы, fix, integrity и MCP.

- **Волна 105 — native generated metadata:** SEC-03an — приоритет
  root-атрибутов и консервативные вложенные правила в native scan и hook.

- **Волна 104 — MCP framing и SDK:** MCP-01d — native strict JSON,
  ограничения ввода/ответов и batch; локальный interop Node/native с TypeScript SDK.

- **Волна 103 — реальный CDP smoke:** UI-01b — дождаться события load,
  ограниченная выборка контраста и widow, проверка на локальном Chromium.

- **Волна 102 — native Git diff:** SEC-03am — единый ограниченный Git diff,
  безопасные ревизии и пути, binary attributes и удалённые integrity-файлы.

- **Волна 101 — native staged и MCP:** SEC-03al, MCP-01c — безопасный
  staged preflight и согласование JSON-RPC envelope с Node; локальная Rust
  проверка с ограничениями доверия к toolchain и зависимостям.

- **Волна 100 — полный остаток:** `docs/REMAINING_WORK.md` перечисляет все
  открытые задачи и проверяется по этому backlog автоматически.

- **Волна 99 — инвентарь генераторов:** REG-02c — поиск conventional
  генераторов во всём Git-дереве, включая ещё не добавленные файлы.

- **Волна 98 — проверка качества на поверхностях:** QUAL-01k — весь
  синтетический challenge через реальный Git diff и pre-tool с метриками.

- **Волна 97 — generated attributes:** SEC-03ak — порядок root-атрибутов и
  консервативная обработка вложенных `.gitattributes`.

- **Волна 96 — MCP JSON-RPC:** MCP-01b — проверка envelope, ID,
  аргументов и изоляция notification от запуска инструментов в Node.

- **Волна 95 — fail-closed diff:** SEC-03aj — бинарные patches исходников и
  unmerged index больше не дают чистый результат в основных Node diff-режимах.

- **Волна 94 — binary attributes:** SEC-03ai — текст, скрытый Git `-diff`,
  больше не выпадает молча из Node diff и mutation selection.

- **Волна 93 — Git отсутствует:** SEC-03ah — ошибка запуска Git не
  маскируется как сканирование вне репозитория.

- **Волна 92 — Git UTF-8:** SEC-03ag — некорректная кодировка diff и
  неоднозначные C-escaped пути не заменяются на U+FFFD.

- **Волна 91 — удалённые проверки:** QUAL-01j — Node integrity diff
  учитывает удалённые тесты, инструкции и конфигурацию harness.

- **Волна 90 — staged context:** SEC-03af — индекс и рабочий файл
  не смешиваются молча; unmerged index даёт ошибку.

- **Волна 89 — Git renames:** SEC-03ae — детерминированная обработка
  переименований для Node gate, integrity и coship.

- **Волна 88 — Git diff refs:** SEC-03ad — single commit, защита от
  Git option injection и fail-closed Git errors в coship.

- **Волна 87 — Git diff paths:** SEC-03ac — общий разбор путей diff для
  Node gate, integrity и coship с проверкой реальными Git-файлами.

- **Волна 86 — завершение потомков verify/mutation:** QUAL-02g — best-effort
  cleanup группы и после штатного выхода shell с закрытыми потоками.

- **Волна 85 — CDP fail-closed:** UI-01a — недоступная навигация или
  неполный render snapshot больше не считаются чистым результатом.

- **Волна 84 — mutation directory bounds:** QUAL-02f — потоковый обход
  директории с проверкой лимита до накопления имён.

- **Волна 83 — достоверность diff-test:** NATIVE-01a — независимые входы,
  явный отказ от async и мутаций, сравнение сообщений ошибок.

- **Волна 82 — реальные Git fixtures для installer:** SEC-02b — исправлены
  регрессионные тесты и добавлен Git worktree/hooksPath end-to-end.

- **Волна 81 — installer JSON fidelity:** SEC-02a — ограниченная строгая
  обработка JSON установщика и doctor без перезаписи неподдерживаемых данных.

- **Волна 80 — trend history:** SEC-03ab — проверка записей перед чтением и
  добавлением, ограничение объёма строк и безопасный текстовый вывод.

- **Волна 79 — MCP scope validation:** MCP-01a — Node не сообщает успех при
  недопустимых типах аргументов, слое или формате.

- **Волна 78 — native replay/process lifecycle:** SEC-03aa — fail-closed
  после неоднозначного native завершения и cleanup Git с группой launcher.
- **Волна 77 — receipt JSON:** SEC-01r — Node и native отвергают
  неоднозначные receipt payloads и небезопасные числовые значения.
- **Волна 76 — native receipt/corpus snapshots:** SEC-03z — nofollow и
  nonblocking optimistic reads для receipt workspace, mutation и detbench.
- **Волна 75 — native scan scope:** SEC-03y — ограничены L1 source reads,
  traversal и выбранные Git-процессы; защищён post-tool stdin-path.
- **Волна 74 — native metadata:** SEC-03x — bounded чтения конфигурации,
  baseline и root attributes в CLI и MCP, ограничение matching work.
- **Волна 73 — native write snapshots:** SEC-03w — bounded optimistic
  preflight и публикация baseline/fix/verify, с проверкой staged файла.
- **Волна 72 — bounded native launcher:** SEC-03v — лимиты stdin и вывода,
  deadlines процессов и fail-closed без повтора после таймаута/overflow.
- **Волна 71 — native hook file inputs:** SEC-03u — bounded snapshots
  config, root attributes, patch source и stop transcript; unsafe targets делегируются.
- **Волна 70 — native breaker state:** SEC-03t — bounded optimistic
  read/write для экспериментального hook state; опасные targets делегируются.
- **Волна 69 — benchmark checkout:** SEC-03s — отдельные временные
  checkout вместо мутации чужого cache, проверка revision и безопаснее cleanup.
- **Волна 68 — detbench generator:** SEC-03r — bounded corpus preflight,
  проверенная замена и сохранение конкурирующих/чужих targets.
- **Волна 67 — native hook JSON:** SEC-03q — ограничен native stdin и
  неоднозначные payload/transcript lines делегируются Node; не полная parity.
- **Волна 66 — diagnostics:** SEC-03p — bounded docs traversal, diff-test
  cases, bench history и чтение audit для detbench generator.
- **Волна 65 — architecture/drift metadata:** SEC-03o — bounded reads
  конфигов и манифестов, ошибочные файловые состояния не скрываются.
- **Волна 64 — integrity traversal:** SEC-03n — ограниченный обход
  supply-chain файлов и общий бюджет source inputs для Node integrity.
- **Волна 63 — process supervision:** SEC-03m — cleanup POSIX process group
  при ошибке даже после завершения shell; ограничены event input и deadline
  child-процессов PR triage. Это не process sandbox и не гарантия потомков.
- **Волна 62 — UI и диагностика:** SEC-03l — ограниченные optimistic
  snapshots UI, token inputs, audit и breaker state; небезопасные файлы не
  перезаписываются. Audit/breaker остаются best effort, native пути и гонки
  требуют отдельной работы.
- **Волна 61 — Node hook JSON:** SEC-03k — malformed и неоднозначный JSON
  hooks/MCP/transcript отвергается; полный schema contract и native parity
  отдельных негативных случаев остаются открытыми.

- **Волна 60 — вспомогательные входы и процессы:** SEC-03j — snapshots
  input/layers/transcript, безопаснее trend writer и deadlines выбранных Git/
  doctor/arch/bench вызовов; другие поверхности и race-free модель открыты.

- **Волна 59 — stdin и MCP:** SEC-03i — ограниченные stdin и MCP framing,
  timeout для одноразовых hooks и backpressure ответа; native parity для
  новых пределов, malformed payload policy и живые клиенты остаются открыты.

- **Волна 58 — ограниченный обход:** SEC-03h — лимиты и fail-closed
  перечисление source/UI/prose, проверка Git paths; файловые гонки и другие
  обходы остаются открытыми.

- **Волна 57 — Node scan cache:** SEC-03g — файловый cache заменён
  ограниченным process-local LRU с проверкой содержимого и policy; между
  CLI-запусками ускорения нет, старые файлы cache не изменяются.

- **Волна 56 — Node source reads:** SEC-03f — bounded snapshots для
  источников, отказ unsafe targets в scan/hooks/MCP и бюджет полного scan;
  cache, остальные traversal, races и кроссплатформенность открыты.

- **Волна 55 — generated metadata и Git:** SEC-03e — bounded чтение
  root `.gitattributes`, ограниченный matcher и таймаут основных Git-вызовов;
  nested attributes, потомки и другие Git-вызовы остаются открытыми.

- **Волна 54 — Node config reads:** SEC-03d — ограниченные optimistic
  snapshots, строгий UTF-8 и отказ при ошибках config в CLI/hooks/MCP;
  полная валидация синтаксиса, race-free чтение и другие платформы открыты.

- **Волна 1 — основа:** REF-01, REF-02, DOC-01 — выполнены локально;
  REF-03 и задачи безопасности остаются открытыми.
- **Волна 2 — генерация:** REG-02a — выполнена локально; REG-01 и REG-02b
  требуют отдельной работы и реального CI.
- **Волна 3 — receipt hardening:** SEC-01a и SEC-01b — выполнены локально;
  аутентификация и race-free файловая модель остаются открытыми.
- **Волна 4 — качество:** QUAL-01a — выполнена локально для Node на небольшом
  синтетическом корпусе; более широкая оценка и Rust остаются открытыми.
- **Волна 5 — installer и registry:** SEC-02a и REG-01a — выполнены
  локально; гонки, транзакционность и полноценный lifecycle остаются открыты.
- **Волна 6 — Rust quality:** QUAL-01b — выполнена локально в Linux;
  независимый корпус и межплатформенное подтверждение остаются открыты.
- **Волна 7 — detbench hardening:** QUAL-01c и SEC-02b — выполнены
  локально; corpus остаётся синтетическим, installer не транзакционен.
- **Волна 8 — trust design:** SEC-01c описывает критерии; SEC-01 остаётся
  открытой до независимой реализации и проверки.
- **Волна 9 — кодировки detbench:** QUAL-01d — выполнена локально для Node
  и Rust; остальные форматы входа и платформы требуют отдельной проверки.
- **Волна 10 — чтение receipt:** SEC-01d — выполнена локально для Node;
  межплатформенные проверки и надёжная независимая подпись остаются открыты.
- **Волна 11 — native receipt:** SEC-01e — ограничено чтение и добавлены
  проверки изменения файла; гонки open и доверие к receipt остаются открытыми.
- **Волна 12 — Unicode и duplicate keys:** SEC-01f/QUAL-01e — проверяются
  строки до `JSON.parse`; общая совместимость JSON и безопасность открыты.
- **Волна 13 — сохранение rules:** SEC-02c — локальная защита от перезаписи
  изменённых файлов и блоков; автоматическая миграция и гонки остаются открыты.
- **Волна 14 — сохранение pre-commit:** SEC-02d — modified/legacy blocks не
  перезаписываются; полноценный lifecycle и файловые гонки остаются открыты.
- **Волна 15 — сохранение hook metadata:** SEC-02e — при изменённых matcher,
  полях, event или mode файл не перезаписывается; lifecycle остаётся открытым.
- **Волна 16 — исследование качества:** QUAL-01f — добавлен небольшой
  challenge с открыто сообщаемыми ошибками; репрезентативная оценка не получена.
- **Волна 17 — неоднозначный JSON installer:** SEC-02f — повторные ключи и
  некорректный UTF-8 сохраняются; транзакционность и гонки остаются открыты.
- **Волна 18 — открытый receipt descriptor:** SEC-01g — тип и число ссылок
  проверяются до усечения; race-free запись и модель доверия остаются открыты.
- **Волна 19 — version checks receipt:** SEC-01h — best-effort проверка
  изменений до/после чтения Node; атомарный снимок и доверие не обеспечены.
- **Волна 20 — workspace receipt:** SEC-01i — ограниченное чтение и
  best-effort metadata checks отдельных файлов, но не атомарный снимок дерева.
- **Волна 21 — первоисточники:** REF-03a — уточнены два численных
  утверждения; полноценный аудит остальных референсов остаётся открытым.
- **Волна 22 — права pre-commit:** SEC-02g — локально сохранены существующие
  права и ограничен временный файл; race-free запись и Windows не подтверждены.
- **Волна 23 — стабильность Node detbench:** QUAL-01g — bounded/nonblocking
  чтение с metadata checks; native open и snapshot races остаются открыты.
- **Волна 24 — стабильность native detbench:** QUAL-01h — metadata checks до
  и после чтения, но native open/FIFO и snapshot races остаются открыты.
- **Волна 25 — функциональные источники:** REF-03b — сверены Hallmark и
  anti-slop на закреплённых версиях; полный аудит остальных источников открыт.
- **Волна 26 — результат Node mutation:** QUAL-02a — ошибки запуска больше не
  считаются успешным убийством мутанта, но sandbox и изоляции запусков нет.
- **Волна 27 — пути Node mutation:** QUAL-02b — preflight выбранных путей и
  копий ограничивает статические symlink/outside writes, но гонки остаются.
- **Волна 28 — независимые mutation runs:** QUAL-02c — bounded seed и отдельные
  копии заменяют общий workspace и ссылку на исходные зависимости.
- **Волна 29 — Node mutation diff:** QUAL-02d — отдельный строгий Git selector,
  staged сверяется с индексом; атомарного snapshot дерева и sandbox нет.
- **Волна 30 — управление процессом Node mutation:** QUAL-02e — единый async
  supervisor с ограничением вывода, deadline и best-effort POSIX process group.
- **Волна 31 — Node verify supervisor:** SEC-01j — общий async supervisor,
  pending checks и ограничение custom target; подписи и race-free модели нет.
- **Волна 32 — полный хеш workspace:** SEC-01k — Node отказывается от
  size/mtime surrogate; файлы свыше 4 МиБ теперь требуют явного решения.
- **Волна 33 — имена файлов receipt:** SEC-01l — Node отклоняет не-UTF-8
  имена вместо неоднозначного декодирования; валидный UTF-8 сохраняется.
- **Волна 34 — типы записей Node receipt:** SEC-01m — Node отказывает на
  включённых symlink и специальных файлах; native согласован в SEC-01n.
- **Волна 35 — ограничение Node receipt:** SEC-01o — глубина, число записей
  и общий объём включённых файлов ограничены; native согласован в SEC-01p.
- **Волна 36 — типы записей native receipt:** SEC-01n — native также отказывает
  на включённых symlink и специальных файлах; гонки и платформы остаются открыты.
- **Волна 37 — ограничение native receipt:** SEC-01p — аналогичные границы и
  Node/native boundary tests; межплатформенный и внешний прогон остаётся открытым.
- **Волна 38 — pending native verify:** SEC-01q — preflight после инвалидирования,
  контроль default и custom до/после hash; atomic и trust boundary по-прежнему нет.
- **Волна 39 — отказ от предположений о hooks:** SEC-02h — распознанные
  команды не перезаписываются по форме пути; явная ownership-модель ещё открыта.
- **Волна 40 — npm script ownership:** SEC-02i — существующие команды
  сохраняются независимо от похожего пути; смена strict mode требует review.
- **Волна 41 — исследование качества:** QUAL-01i — расширен synthetic challenge
  и проверен выбранный rule через полный CLI scan; репрезентативности нет.
- **Волна 42 — native launcher без автоматической миграции:** SEC-02j —
  актуализированы integration tests и инструкции после отказа от эвристик.
- **Волна 43 — npm preflight:** SEC-02k — конфликт scripts отменяет установку
  до записи package.json и pre-commit; это ещё не транзакция.
- **Волна 44 — безопаснее запись package.json:** SEC-02l — bounded snapshot,
  временный файл и повторная проверка, без гарантии атомарной multi-file установки.
- **Волна 45 — сохранность pre-commit:** SEC-02m — ограниченное чтение,
  проверка версии и отказ от перезаписи появившегося нового hook.
- **Волна 46 — сохранность hook JSON:** SEC-02n — bounded preflight всех
  выбранных поверхностей, проверка версии и защита от замещения при создании.
- **Волна 47 — сохранность rules:** SEC-02o — bounded план всех файлов,
  optimistic append Copilot и создание новых без замещения чужих.
- **Волна 48 — исчезновение installer target:** SEC-02p — исчезновение после
  исходной проверки больше не трактуется как заранее отсутствовавший файл.
- **Волна 49 — bounded doctor surfaces:** SEC-02q — диагностика установленного
  package, pre-commit и hook JSON без неограниченного чтения.
- **Волна 50 — bounded doctor inputs:** SEC-02r — config, baseline и
  ограниченное перечисление OpenCode plugins при диагностике.
- **Волна 51 — Node baseline writes:** SEC-03a — ограниченный snapshot,
  обнаружение изменений и создание без замещения для write/prune.
- **Волна 52 — Node fix:** SEC-03b — bounded preflight, строгая кодировка и
  проверяемые замены без претензии на многофайловую транзакцию.
- **Волна 53 — Node baseline reads:** SEC-03c — bounded fail-closed чтение
  в scan/diff/post-tool/harness и MCP без зависания на special files.
- **Далее:** в первую очередь P0-безопасность и P1-интеграции/качество;
  задачи, требующие подтверждения внешних систем, остаются открытыми.

## P0 — доказательства и безопасность

- [x] **REF-01: исправить очевидные подмены ссылок.** Имена 21 ссылок формата
  `owner/repo` в roadmap сопоставлены с GitHub API и заменены на полученные
  канонические адреса; переименованный `o3co/agent-fcot` отражён в подписи.
  Добавлена offline-проверка совпадения имени репозитория с URL и тесты на
  подмену хоста/пути. Она не проверяет доступность и содержание ссылок.
- [x] **REF-02: завести выборочную карту реализации.**
  `docs/REFERENCE_AUDIT.md` связывает приоритетные идеи с кодом, тестами и
  явными ограничениями; это не исчерпывающий аудит всех ссылок.
- [x] **DOC-01: исправить известные противоречия статуса.** Уточнены native UI
  snapshots, локальная диагностика бинарника и границы доверия к receipt;
  исторический roadmap больше не объявляет неподтверждённый релиз готовым.
  `tests/reference-links/documentation.mjs` фиксирует формулировки границ;
  поведение doctor отдельно проверяет `tests/native-doctor/test.mjs`.
- [x] **REF-03a: проверить две численные ссылки roadmap.** Зафиксированы
  исходные версии, лицензии репозиториев, условия и невоспроизведённые результаты
  `shadcn-ui/lint` и `stopslop` PR #55 в `docs/REFERENCE_AUDIT.md`; ошибочные
  обобщения про токены и precision уточнены. Это не независимая репликация.
- [x] **REF-03b: сверить атрибуции UI snapshot и mutation/receipt.**
  В `docs/REFERENCE_AUDIT.md` зафиксированы commit, исходные файлы, лицензии
  репозиториев и отличие функциональности; roadmap больше не утверждает, что
  Hallmark блокирует любую потерю заголовка или mutation гарантирует качество.
  Внешний код не запускался и не импортировался.
- [ ] **REF-03: полный аудит остальных источников и утверждений.** Для каждого
  референса зафиксировать прямую ссылку, конкретную версию/commit, лицензию,
  проверенное утверждение, выбранную идею, наш код и тест; явно обозначить
  отклонённые идеи и неподтверждённые цифры. Проверить первоисточники, а не
  только существование URL. Не импортировать чужой код без проверки лицензии.
- [x] **SEC-01a: fail-closed проверка Node receipt.** Проверяются структура,
  дата, file count и future timestamp при `--max-age`; ошибки чтения дерева
  больше не игнорируются, а явный `--check-receipt` нельзя погасить rule config.
  `tests/receipt/test.mjs` покрывает CLI, Stop и повреждённые данные.
- [x] **SEC-01b: инвалидировать устаревший receipt при запуске Node verify.**
  До команды записывается pending для default и выбранного custom receipt;
  тестируется принудительное прерывание команды после pending на POSIX и статические
  symlink/hardlink targets. Это не атомарная транзакция и не sandbox.
- [x] **SEC-01c: описать границу доверия и критерии будущего протокола.**
  `docs/RECEIPT_TRUST.md` фиксирует независимого issuer, challenge, snapshot и
  adversarial acceptance cases. Это проект модели, не реализация или доказательство.
- [x] **SEC-01d: ограничить и проверить чтение Node receipt.** Проверяются
  обычный файл, размер до 1 MiB, UTF-8 и Unicode; статические symlink и FIFO
  отклоняются, `O_NOFOLLOW`/`O_NONBLOCK` используются где доступны. Тесты —
  `tests/receipt/test.mjs`; гонки и подделка неподписанного receipt остаются.
- [x] **SEC-01e: ограничить чтение native receipt.** Максимум 1 MiB плюс
  один байт, best-effort metadata до/после чтения, тесты границы, invalid UTF-8,
  статических FIFO и symlink в `tests/native-receipt/test.mjs`. Замена пути
  между проверкой и open по-прежнему может приводить к следованию ссылке или
  блокировке на FIFO; это не race-free защита и не подпись.
- [x] **SEC-01f: Unicode в перезаписанных JSON keys receipt.** Node проверяет
  escapes до `JSON.parse`, чтобы duplicate key не скрыл одиночный surrogate;
  обе реализации покрыты `tests/receipt/test.mjs` и `tests/native-receipt/test.mjs`.
- [x] **SEC-01g: проверять открытый Node receipt до усечения.** Writer
  открывает без `O_TRUNC`, проверяет regular file и link count через `fstat`,
  затем усекает. Тест имитирует устаревший preflight для hardlink; реальные
  конкурентные гонки, symlink родителей и непроверенные платформы остаются.
- [x] **SEC-01h: обнаруживать изменения Node receipt при чтении.** До/после
  чтения сравниваются metadata descriptor и пути, размер и время в ns;
  `tests/receipt/test.mjs` имитирует расхождения на открытии, чтении и пути.
  Это best-effort, тест не доказывает защиту от реальных гонок или снимок.
- [x] **SEC-01i: ограничить чтение файлов Node workspace при receipt.**
  Проверяется regular file и metadata descriptor/пути, обычное чтение ограничено
  4 MiB плюс байт; на момент волны для больших файлов сохранялся size/mtime,
  который впоследствии удалён в SEC-01k. `tests/receipt/workspace-stability.mjs`
  проверяет hash-формулы допустимых файлов и имитирует изменения; это не snapshot и не
  охватывает symlinks, исключения и подмену каталогов.
- [x] **SEC-01j: fail-closed запуск Node verify.** `--verify` и `--mutate`
  используют один async supervisor с отдельными лимитами; timeout, сигнал и
  переполнение возвращают 2 без финального receipt. После штатного завершения
  проверяется неизменность pending до и после hash дерева. Custom write target
  ограничен файлом непосредственно внутри `.stop-ai-slop` (намеренное изменение
  контракта). `tests/receipt/process.mjs` проверяет состояние, пределы вывода,
  тайм-аут, SIGTERM и конфликт опций на Linux Node 18.20.8, 20.20.2 и
  22.22.3. Команда может подделать receipt,
  проверки не атомарны; Windows/macOS и внешний CI не подтверждены.
- [x] **SEC-01k: отказаться от метаданных вместо содержимого.** Node теперь
  отказывает на включённых workspace-файлах свыше 4 MiB, а не принимает
  size/mtime surrogate. Перед командой выполняется preflight после pending,
  затем хеш дерева рассчитывается повторно. `tests/receipt/oversize.mjs`
  воспроизводит изменение без смены размера и mtime, проверяет 4 MiB, 4 MiB+1,
  рост после запуска, CLI/Stop и явные исключения на Linux Node 18.20.8,
  20.20.2 и 22.22.3. Старые квитанции с большими
  включёнными файлами перестают проверяться; исключённые файлы не покрываются.
  Это не защита от подделки или race-free snapshot; Node/native статусы могут
  различаться, Windows/macOS и внешнее CI не подтверждены.
- [x] **SEC-01l: исключить неоднозначность имён workspace.** Node читает
  имена как байты и строго декодирует UTF-8, сохраняя начальный BOM. На POSIX
  неверное имя больше не сопоставляется валидному имени с U+FFFD. Preflight и
  повторный хеш отказывают; исключённые каталоги не обходятся и не покрываются.
  `tests/receipt/path-encoding.mjs` проверяет коллизию, pending/CLI, изменение
  после запуска и исключение на Linux Node 18.20.8, 20.20.2 и 22.22.3.
  Windows-раздел с неверными байтами пропущен,
  Windows/macOS и внешний CI не подтверждены; атомарности по-прежнему нет.

- [x] **SEC-01m: не пропускать типы записей в Node receipt.** Включённые
  symlink, FIFO и другие не-regular записи вызывают ошибку при preflight и
  итоговом hash; явные исключения и встроенные исключённые каталоги по-прежнему
  вне покрытия. `tests/receipt/entry-types.mjs` проверяет изменения после receipt,
  FIFO, исключения, CLI и pending на Linux Node 18.20.8, 20.20.2 и 22.22.3.
  Статические тесты не доказывают защиту от
  гонок; native согласован в SEC-01n, Windows/macOS и внешний CI не подтверждены.
- [x] **SEC-01n: согласовать native workspace receipt с Node.** Native отклоняет
  включённые symlink, FIFO и другие не-regular записи; исключённые каталоги не
  обходятся. Тесты native-receipt и native-verify проверяют существующий receipt,
  preflight, post-command и исключения на Linux. Исправлен старый тест, ошибочно
  ожидавший, что Node пропустит dangling symlink после SEC-01m. Rust workspace
  tests прошли на локальном toolchain 1.88.0; GitHub source archives зависимостей
  не сверены с crates.io архивами. Windows/macOS и внешний CI не подтверждены;
  проверка статических записей не делает обход race-free.

- [x] **SEC-01o: ограничить обход Node receipt.** Каталоги читаются постепенно;
  допускаются глубина до 64, 10 000 прочитанных записей и 256 MiB суммарного
  содержимого включённых файлов (при прежнем пределе 4 MiB на файл). Записи
  исключённых объектов в посещённом каталоге учитываются в лимите, содержимое
  исключённых каталогов не обходится. `tests/receipt/workspace-limits.mjs`
  проверяет границы, CLI, pending и рост после команды на Linux Node 18.20.8,
  20.20.2 и 22.22.3. Это ограничение, а не атомарный снимок или sandbox;
  native согласован в SEC-01p, Windows/macOS и внешний CI отдельно не подтверждены.
- [x] **SEC-01p: согласовать ограничения native receipt.** Native ограничивает
  посещённые записи, глубину и суммарный размер теми же значениями, что и Node;
  размер проверяется до чтения очередного файла. `tests/native-receipt/limits.mjs`
  сравнивает границы, исключённые записи/каталоги и pre/post-command на Linux
  (Node 18.20.8, 20.20.2 и 22.22.3; native Rust 1.88.0); статусы ошибок
  Node/native различаются. Тест добавлен в CI, но внешний прогон,
  Windows и macOS не подтверждены. Это не решает race conditions или доверие.

- [x] **SEC-01q: инвалидировать native receipt до preflight дерева.** После
  проверки опций и целей native пишет pending, затем проверяет дерево до запуска.
  При custom target содержимое default и custom проверяется до и после повторного
  hash; изменённые командой записи не перезаписываются. Native receipt/verify
  tests покрывают прежний валидный receipt, preflight и подмену или удаление
  default на Linux (Rust 1.88.0, Node 18.20.8, 20.20.2 и 22.22.3).
  Проверка не атомарна, команда имеет права пользователя;
  частичный сбой записи двух targets, Windows/macOS и внешний CI остаются открыты.

- [x] **SEC-01r: однозначный receipt JSON.** Node/native отвергают повторные
  ключи, NUL, некорректный Unicode, чрезмерную глубину и значения; native
  также соблюдает пределы JS safe integer. Stop не принимает такой receipt.
  Это несовместимо с ранее допустимыми неоднозначными файлами и не защищает
  unkeyed digest от подделки. Linux Node 18/20/22 и Rust проверены локально;
  другие платформы и внешний CI не подтверждены.
- [ ] **SEC-01: политика доверия к receipt.** Разработать и проверить модель,
  в которой подтверждение запуска имеет понятного доверенного издателя. Не
  называть обычный SHA-256 подписью; отдельно документировать стоимость и
  ограничения, доступность ключей и конкурентные запуски.
- [x] **SEC-02a: безопасное сохранение пользовательских установок.**
  Cursor/Devin rules не перезаписывают чужой или изменённый контент; preflight
  для hooks, rules и `--install` отказывает на статических symlink/hardlink и
  специальных файлах, npm-скрипты с неизвестными командами сохраняются,
  небезопасные shell-пути отклоняются. Регрессии в
  `tests/harness-install/rules-security.mjs`; см. ограничения в
  `docs/HARNESS_SUPPORT.md`. Тесты POSIX ссылок не подтверждают Windows.
- [x] **SEC-02b: неоднозначные marker blocks.** Повреждённые, повторные и
  переставленные маркеры pre-commit блокируют установку до правок package.json;
  неоднозначный Copilot rules block пропускается без изменений. Тесты —
  `tests/harness-install/rules-security.mjs`; иные поверхности и гонки по-прежнему
  требуют отдельной работы.
- [x] **SEC-02c: сохранять изменённые rules с маркером.** Windsurf, Aider и
  Cline больше не перезаписываются по одному первому маркеру; изменённый
  Copilot HTML-блок тоже сохраняется. Старые сгенерированные версии требуют
  ручной миграции. `tests/harness-install/rules-security.mjs` проверяет
  изменённые файлы, блок и повторную установку; это не защита от гонок.
- [x] **SEC-02d: сохранять изменённый pre-commit block.** До правки package
  отклоняются непохожие на текущий шаблон блоки, даже с корректными маркерами;
  точные шаблоны разрешают переключение `--strict`. Старые блоки нужно
  перенести вручную. Регрессии — `tests/harness-install/rules-security.mjs`
  и self-test golden; это статический preflight, не атомарность.
- [x] **SEC-02e: сохранять изменённые shared hook entries.** Codex, Devin и
  Claude configs с распознанной командой и изменённым matcher, дополнительными
  полями, неожиданным event или mode пропускаются целиком; автоматическое
  обновление по legacy path впоследствии отключено в SEC-02h. `tests/harness-install/hook-modified.mjs`
  проверяет случаи локально; эвристика не доказывает ownership и не решает гонки.
- [x] **SEC-02f: не перезаписывать неоднозначный JSON.** Для package.json и
  hook configs обнаруживаются duplicate keys (включая escaped и вложенные) и
  invalid UTF-8 до сериализации; package-конфликт блокирует pre-commit. Тесты —
  `tests/harness-install/duplicate-json.mjs`. Проверка не race-free.
- [x] **SEC-02g: не расширять права существующего POSIX pre-commit.**
  Добавляется только owner execute; временная запись использует более строгий
  process-wide umask с восстановлением даже при ошибке. Тест проверяет режимы,
  рестарт и имитированный сбой. Новый hook может быть owner-only, после сбоя
  может остаться ограниченный temporary file; гонки и Windows не проверены.
- [x] **SEC-02h: не удалять shared hooks по эвристике пути.** Распознанные
  команды не считаются доказательством ownership: существующий Codex/Devin/Claude
  файл сохраняется, Copilot сохраняется при любом несовпадении с текущим файлом.
  Для новых записей используется append-only merge без удаления пустых чужих
  событий; несовместимые event shapes пропускаются. Смена пути или launcher требует
  ручной миграции. `tests/harness-install/unowned-hooks.mjs` проверяет совпадающие,
  старые, повторные и смешанные команды, shape и идемпотентность на Linux
  Node 18.20.8, 20.20.2 и 22.22.3. Распознаватель
  не охватывает все варианты; явной ownership-модели, rollback и race-free записи
  пока нет. Windows/macOS и внешний CI не подтверждены.

- [x] **SEC-02i: не переписывать существующие npm scripts по пути.** Для
  `stop-ai-slop` и `stop-ai-slop:all` добавляются только отсутствующие ключи;
  существующая отличающаяся команда сохраняется и выводится конфликт. Поведение
  впоследствии усилено в SEC-02k: конфликт прерывает установку до изменений. Тесты покрывают старый путь, совпадающий путь с другим mode,
  добавление отсутствующего ключа и повторный запуск на Linux Node 18.20.8,
  20.20.2 и 22.22.3. Это не решает ownership,
  rollback, конкурентную запись или межплатформенную проверку.

- [x] **SEC-02j: привести native launcher tests к контракту ownership.** После
  SEC-02h несколько тестов и две инструкции ошибочно ожидали автоматического
  переключения режима; native-doctor regression воспроизведена и исправлена.
  Тесты проверяют неизменность конфигов при переключении и явное удаление только
  подготовленных тестом записей с сохранением чужих; инструкции требуют review.
  Native launcher, prompt, stop и differential suites прошли на Linux Rust 1.88.0;
  offline source archives зависимостей не сверены с crates.io архивами. Это не
  реализация ownership или uninstall; Windows/macOS и внешний CI остаются открытыми.

- [x] **SEC-02k: preflight npm-конфликтов до записи.** Отличающиеся npm scripts,
  включая переключение strict mode, возвращают exit 2 до изменения package.json
  и pre-commit. Все конфликтные ключи перечисляются без вывода пользовательской
  команды. `tests/harness-install/rules-security.mjs` проверяет сохранность,
  ручное согласование, обе стороны strict mode и идемпотентность на Linux Node
  18.20.8, 20.20.2 и 22.22.3. Статический
  preflight не решает конкурентные изменения и сбои между записями.

- [x] **SEC-02l: не усекать package.json при ошибке записи.** Чтение и результат
  ограничены 4 MiB, descriptor/path metadata и bytes повторно проверяются перед
  заменой; временный файл создаётся эксклюзивно с 0600 и POSIX mode исходника
  устанавливается до rename. Read-only файл отклоняется. Тест
  `tests/harness-install/package-stability.mjs` проверяет границы, права и
  имитирует сбои write/fsync/rename, изменения, подмены symlink/FIFO на Linux
  Node 18.20.8, 20.20.2 и 22.22.3. Общий bounded-read helper переиспользуется
  mutation runner и проверен его тестами. Это best effort: нет lock, race-free
  rename, сохранения ACL/xattrs или транзакции с pre-commit; после прерывания
  временный файл может остаться. Windows/macOS и внешний CI не подтверждены.

- [x] **SEC-02m: bounded pre-commit и проверка изменений.** Preflight строит
  план из файла до записи package.json; вход и результат ограничены 4 MiB,
  невалидный UTF-8/NUL и read-only при изменении отклоняются. До замены или
  no-op файл перепроверяется по metadata и байтам; новый hook публикуется
  hard link без замещения существующего. На POSIX mode сохраняется с добавлением
  owner execute. `tests/harness-install/precommit-stability.mjs` проверяет
  границы, права, ссылки/FIFO, no-op и инъекции open/write/fsync/rename/link,
  включая изменение в промежутке после package.json. Этот второй сбой может
  оставить обновлённый package.json; автоматического rollback нет. Возможны
  гонки после проверки, потеря ACL/xattrs, оставленный temp при аварии или
  ошибке cleanup; link может быть недоступен на некоторых файловых системах.
  Linux Node 18.20.8, 20.20.2 и 22.22.3; Windows/macOS и внешний CI не проверены.

- [x] **SEC-02n: bounded и optimistic запись hook JSON.** Выбранные Codex,
  Devin, Copilot и optional Claude планируются до записи: вход и результат до
  4 MiB, обновляемый read-only файл отклоняется, invalid UTF-8/duplicate keys
  как прежде пропускаются. Существующие файлы проверяются по metadata и байтам,
  новые создаются exclusive hard link; POSIX mode сохраняется. При merge JSON
  переформатируется и BOM может исчезнуть. Тест `tests/harness-install/hook-stability.mjs` проверяет пределы и планирование, mode, injected open,
  write/fsync/rename/link, collision, конкурентные изменения, symlink/FIFO и
  частичную запись предыдущей поверхности. Linux Node 18.20.8, 20.20.2 и
  22.22.3; Windows/macOS и внешний CI не проверены. Это не транзакция и не
  race-free: нет rollback, после проверки возможна гонка, ACL/xattrs/file
  identity могут теряться, при аварии или cleanup может остаться temp, а link
  может быть недоступен на файловой системе. Rules в этой волне не изменены.

- [x] **SEC-02o: bounded план и запись rules.** Все шесть targets проверяются
  и планируются до записи; вход и результат до 4 MiB, файлы с invalid UTF-8
  и Copilot с NUL пропускаются, read-only файл с требуемым append блокирует план.
  Standalone чужие правила по-прежнему сохраняются; Copilot append сверяет
  metadata и байты, существующий завершающий whitespace не урезается, новые
  файлы публикуются exclusive hard link. POSIX mode сохраняется; общий helper планирования используется hooks и rules.
  `tests/harness-install/rules-stability.mjs` проверяет пределы, UTF-8, BOM,
  CRLF, NUL, идемпотентность, отказ и инъекции open/write/fsync/rename/link,
  collision, изменения, symlink/FIFO и частичную установку. Linux Node 18.20.8,
  20.20.2 и 22.22.3; Windows/macOS и внешний CI не проверены. Нет rollback или
  race-free защиты; при замене возможна потеря ACL/xattrs/file identity,
  после сбоя cleanup может остаться temp, а некоторые системы не поддерживают
  hard link. Ошибка cleanup после публикации может сообщить отказ при созданном
  файле. Процесс не защищён от изменений уже пропущенных файлов.

- [x] **SEC-02p: не восстанавливать исчезнувший target как новый.** Optional
  snapshot возвращает отсутствие только при первом `lstat`; ENOENT на открытии
  или повторной проверке существовавшего файла прерывает установку. Тест
  `tests/harness-install/disappearing-target.mjs` имитирует исчезновение на open
  и read для package, pre-commit, четырёх hook JSON и шести rules; проверяются
  сохранность перемещённого файла и отсутствие других записей. Linux Node
  18.20.8, 20.20.2 и 22.22.3; Windows/macOS и внешний CI не проверены. Это не
  lock и не защита от исчезновения до первого `lstat` или гонки после проверки.

- [x] **SEC-02q: bounded чтение installer targets в doctor.** Package,
  pre-commit и четыре hook JSON читаются через snapshot до 4 MiB с отказом на
  invalid UTF-8, symlink/hardlink и специальных файлах; неоднозначные JSON keys
  или shell markers не объявляются исправными. Пути stale scanner очищаются от
  управляющих символов в диагностике. `tests/harness-install/doctor-stability.mjs`
  проверяет лимит, типы, повреждение и отсутствие записи на Linux Node 18.20.8,
  20.20.2 и 22.22.3. Это не атомарный snapshot или гарантия выполнения hooks;
  config, baseline и OpenCode plugins на момент волны отдельно не ограничивались
  (ограничены в SEC-02r); внешние процессы остаются открыты. Windows/macOS и внешний CI не проверены.

- [x] **SEC-02r: bounded вспомогательные данные doctor.** Config и baseline
  диагностируются из проверенного 4 MiB snapshot с отказом на не-UTF-8,
  symlink/hardlink и special files. Переиспользуются отдельные pure parsers;
  другие режимы продолжают читать эти файлы по прежнему контракту. Перебор
  OpenCode plugins ограничен 5000 entries, 256 regular `.ts` и суммарно 32 MiB
  при 4 MiB на файл; symlink и специальные entries при перечислении пропускаются,
  ошибки чтения выводятся. `tests/harness-install/doctor-aux.mjs` проверяет
  границы, файлы и подмены на Linux Node 18.20.8, 20.20.2 и 22.22.3. Это
  best effort, не snapshot дерева и не лимит процессов; Windows/macOS и
  внешний CI не проверены.

- [x] **SEC-03a: не усекать baseline через опасный target.** Node
  `--baseline-write` и `--baseline-prune` делают preflight до scan и сохраняют
  результат через bounded snapshot/recheck и exclusive создание. Symlink,
  hardlink, special, non-UTF-8/NUL и файлы более 4 MiB отклоняются; mode на
  POSIX сохраняется. `tests/baseline/security.mjs` проверяет оба формата prune,
  write, пределы и сбои open/write/fsync/rename/link, подмены, no-op и cleanup;
  Node 18.20.8, 20.20.2 и 22.22.3 на Linux, native baseline parity test прошёл.
  Другие операции чтения baseline не изменялись в этой волне (SEC-03c добавил
  ограничения позже); scan может пропускать нечитабельные
  source files, поэтому полнота не гарантирована. Нет lock, race-free и directory
  fsync; возможны частичный эффект, потеря ACL/xattrs/identity и оставшийся temp.
  Hard link creation может быть недоступно, Windows/macOS и внешний CI не проверены.

- [x] **SEC-03b: планировать и безопаснее записывать Node --fix.** Selected
  files проверяются до записи: не более 10k и 256 MiB, каждый до 4 MiB,
  UTF-8 без NUL, согласованные LF/CRLF, regular single-link, без symlink
  компонентов и вне root. UTF-16 теперь отклоняется вместо перекодирования;
  UTF-8 BOM и mode POSIX сохраняются. Baseline preflight precedes apply;
  dry-run не записывает файлы. Запись через optimistic snapshot/rename; тест
  `tests/fix/security.mjs` проверяет кодировки, границы, пути, режимы, сбои и
  частичное применение на Linux Node 18.20.8, 20.20.2 и 22.22.3. Текущий
  selector/config/generated metadata ещё не ограничены этими лимитами; нет
  snapshot дерева, rollback или race-free гарантии. ACL/xattrs/identity могут
  теряться, temp оставаться после сбоя; Windows/macOS и внешний CI не проверены.

- [x] **SEC-03c: bounded чтение baseline в Node режимах.** Общий reader
  ограничивает input до 4 MiB и отказывает на invalid UTF-8, NUL, symlink,
  hardlink и special files, проверяя descriptor/path до и после чтения.
  Scan, staged/diff, post-tool и harness возвращают exit 2, MCP `slop_scan`
  и `slop_baseline` — tool error; отсутствие файла остаётся пустым baseline.
  `tests/baseline/read-security.mjs` проверяет границы, статические типы,
  подмену на open/read, обе MCP-команды и живой ping на Linux Node 18.20.8,
  20.20.2 и 22.22.3. Это не аутентификация и не race-free snapshot; config,
  file traversal и иные данные здесь не ограничены, Windows/macOS и внешний
  CI не проверены.

- [x] **SEC-03d: bounded чтение Node config.** 4 MiB optimistic snapshot,
  strict UTF-8/NUL и отказ unsafe file types; config загружается заново для
  каждого `evaluateEdit`, ошибки не превращаются в default config в hooks.
  `tests/config/security.mjs` покрывает CLI, MCP, hooks и open/read races на
  Linux Node 18/20/22. YAML subset не является строгим YAML validator;
  race-free чтение, Windows/macOS и внешний CI не подтверждены.

- [x] **SEC-03e: root generated metadata и основные Git-вызовы.** Ограниченный
  snapshot `.gitattributes`, strict UTF-8/NUL, matcher с work budget; Git
  rev-parse, ls-files и diff имеют таймаут 10 секунд и лимиты вывода; diff
  отключает external diff/textconv и fsmonitor. Ошибка не означает «не repo».
  Root metadata проверяется до diff, включая FIFO. Это не process sandbox:
  потомки, вложенные attributes, другие Git-вызовы и filesystem races остаются.
  Linux Node 18/20/22; Windows/macOS и внешний CI не проверены.

- [x] **SEC-03f: Node source snapshots.** `readDisk` и `readScannable` читают
  стабильные файлы до 4 MiB и отказывают unsafe types и изменение snapshot;
  scan/MCP ограничивают 10000 файлов и 256 MiB. Отсутствующие tracked файлы
  остаются исключены из working-tree scan, binary и UTF-16 поведение сохранено.
  Это optimistic checks, другие traversals вне данных гарантий; Linux
  Node 18/20/22, Windows/macOS и внешний CI не проверены.

- [x] **SEC-03g: безопаснее Node scan cache.** Persisted mtime/size cache и
  его чтение/запись удалены; `--cache` использует ограниченный process-local
  LRU, повторно читает source и учитывает текст, policy, профиль и generated
  статус. Старые файлы не удаляются. Между CLI-запусками ускорения нет;
  `STOP_AI_SLOP_CACHE` и `STOP_AI_SLOP_CACHE_PATH` больше не действуют.
  Linux Node 18/20/22; Windows/macOS и внешний CI не проверены.

- [x] **SEC-03h: ограничить выбор файлов.** Общий итеративный обход source,
  UI и prose ограничивает 100000 entries, глубину 64, 10000 путей/выбранных
  файлов и отказывает на ошибках чтения; выбранные symlink paths запрещены.
  Git ls-files ограничен 32 MiB и 100000 именами; invalid UTF-8 и unsafe paths
  отклоняются. Не атомарный snapshot: races, другие traversal и неоткрываемые
  непопавшие в выбор ссылки остаются. Linux Node 18/20/22; другие OS и CI нет.

- [x] **SEC-03i: ограничить stdin и MCP framing Node.** Pre-tool, stdin-path,
  prompt, stop и stdin prose: 4 MiB, строгий UTF-8, NUL rejection, 10-секундный
  deadline получения входа. MCP NDJSON ограничивает строку 4 MiB, batch 4096
  сообщений/32 tool calls, ответ 8 MiB, учитывает backpressure и продолжает
  работу после неверной строки. Ошибки размера/чтения завершают hooks exit 2;
  прежняя обработка malformed JSON остаётся открытой политикой. Deadline не
  ограничивает последующее исполнение; потоковый MCP не имеет idle deadline.
  Linux Node 18/20/22; native новые лимиты, другие ОС и реальный клиент не проверены.

- [x] **SEC-03j: auxiliary input, trend и вызовы процессов.** `--input`,
  layers file и stop transcript читаются как bounded 4 MiB UTF-8 snapshots;
  ошибки transcript больше не подавляются JSON parser. Trend ограничен на
  чтение/запись и использует optimistic temp/rename или exclusive create.
  Doctor, hook-path lookup, mutation Git, trend Git, churn и deslop имеют
  10-секундный deadline; bench Git — 120 секунд. Ошибка hooks lookup блокирует
  install до записи. Не sandbox: потомки и другие вызовы могут продолжаться;
  malformed transcript lines всё ещё пропускаются, JSON не валидируется как
  полная схема. Linux Node 18/20/22; native parity новых ограничений, другие
  ОС, ACL/xattrs и внешний CI не подтверждены.

- [x] **SEC-03k: строгий Node hook JSON.** Синтаксис, повторные (включая
  escaped) ключи, некорректный Unicode/NUL, depth 64 и 100000 values/keys
  проверяются до обработки hook и MCP; malformed transcript lines отклоняются.
  Pre-tool/stdin-path при некорректном JSON возвращают 2; без цели и неизвестные
  события всё ещё могут игнорироваться. Нет полной schema-валидации, и native
  fast path может принимать случаи, которые отклоняет Node: это не parity и не
  проверка реального клиента. Linux Node 18/20/22; Windows/macOS и CI не проверены.

- [x] **SEC-03l: ограничить Node UI, audit и breaker файлы.** UI snapshots,
  design inputs, audit и breaker state используют 4 MiB strict UTF-8 optimistic
  reads; symlink/hardlink/special, NUL и changed файлы отклоняются. UI snapshot
  требует валидную структуру; source capture ограничен 10k файлов/256 MiB.
  Audit и breaker best effort: ошибка записи не разрешает запрещённый edit,
  но журнал или предупреждение о цикле могут потеряться. Записи проверяют
  старую версию и используют temporary/exclusive publication; конкурентные
  записи могут теряться, остаются parent/rename races и потеря ACL/xattrs.
  Это Node contract, не гарантия native parity или интеграции с клиентами.
  Linux Node 18/20/22 проверен; Windows/macOS и внешний CI не проверены.
- [x] **SEC-03m: закрыть post-exit cleanup и PR triage.** Node supervisor
  при deadline/overflow отправляет POSIX группе SIGKILL и после выхода shell,
  пока оставшиеся потомки удерживают pipes. `pr-triage` ограничивает event input
  4 MiB и каждый scanner child 120 секундами/64 MiB на поток, ошибки дают 2.
  Группа и timeout — best effort, не sandbox: detached потомки, успешный shell
  без открытых pipes (см. последующее изменение QUAL-02g), PID reuse, Windows и синхронные вызовы оставались рисками;
  не доказана полная очистка дерева. Linux Node 18/20/22 проверен локально,
  Windows/macOS и внешний CI не проверены.
- [x] **SEC-03n: ограничить Node integrity supply-chain обход.** Общий
  итеративный обход учитывает 100k entries, depth 64 и 10k выбранных файлов;
  сохраняет специальные скрытые каталоги и exclusions, ошибки чтения/ссылки
  не скрывает. Совокупный integrity input ограничен 10k файлов/256 MiB.
  Это не атомарный snapshot; скрытые/skipped директории вне покрытия, native
  parity, Windows/macOS и внешний CI не подтверждены.
- [x] **SEC-03o: ограничить Node architecture/drift metadata.** TS/JS config,
  go.mod, package.json, Cargo.toml, pyproject.toml и requirements.txt читаются
  optimistic 4 MiB UTF-8 snapshot; unsafe/changed paths и ошибки дают CLI 2
  или MCP tool error. Поиск package не выходит за root. Drift source inputs
  ограничены 10k/256 MiB. Синтаксически неверный JSON по-прежнему игнорируется;
  это не полный parser, atomic snapshot или native parity. Linux Node 18/20/22
  проверен; Windows/macOS и внешний CI не проверены.
- [x] **SEC-03p: ограничить Node diagnostics inputs и bench history.**
  Drift docs enumeration/read budget, strict 4 MiB `--cases` до import, 10k
  cases, optimistic read/write bench history и bounded audit mining; ошибки
  не маскируются clean result. `--diff-test` выполняет доверенный JS в текущем
  процессе (не sandbox, timeout отсутствует); прямая запись corpus заменена
  позднее в SEC-03r; bench cache заменён временными checkout в SEC-03s,
  но Git и гонки остаются риском. Linux Node 18/20/22 проверен;
  native parity, Windows/macOS и внешний CI не подтверждены.
- [x] **SEC-03q: не разрешать неоднозначный native hook JSON.** Native
  pre-tool, prompt/stop и stdin-path проверяют UTF-8/NUL, 4 MiB и JSON
  duplicate keys, depth 64 и 100k values/keys; stop transcript проверяет каждую
  непустую строку. Unsupported pre/prompt/stop дают 75 для Node fallback,
  stdin-path даёт 2. Нет stdin deadline, launcher всё ещё буферизует без лимита;
  native transcript file и config/source/breaker имеют незакрытые файловые
  риски, MCP и схема полностью не выровнены. Linux Rust 1.88 проверен локально;
  Windows/macOS, реальный клиент и внешний CI не подтверждены.
- [x] **SEC-03r: безопаснее обновлять corpus detbench generator.** `--check`,
  `--normalize`, `--write` используют 4 MiB strict UTF-8 snapshot, проверяют
  формат/неоднозначность и не перезаписывают небезопасные или изменившиеся
  targets; запись через temporary replacement/exclusive create. Невалидный
  существующий corpus теперь ошибка, даже в `--write`. Это optimistic checks,
  не locking/атомарная транзакция; ACL/xattrs и гонки остаются. Linux Node
  18/20/22 проверен локально; Windows/macOS и внешний CI не подтверждены.
- [x] **SEC-03s: не изменять существующий benchmark cache.** Node bench каждый
  репозиторий загружает во временный каталог, сверяет commit и проверяет его
  identity до cleanup; старый cache и `STOP_AI_SLOP_BENCH_CACHE` не используются.
  Fetch выполняется заново, поэтому сеть нужна каждый раз. Git init/fetch/checkout
  работают с очищенными GIT_* настройками, без шаблона и с disabled hooks;
  scan ls-files использует тот же изолированный Git env. Это не sandbox,
  race-free очистка или ограничение сетевого/дискового объёма; потомки и остатки
  после прерывания возможны. Локальный Linux Node 18/20/22; Windows/macOS и
  внешний CI не проверены.
- [x] **SEC-03t: безопаснее native breaker state.** Native pre-tool читает
  4 MiB regular single-link snapshot с проверкой symlink компонентов и
  O_NOFOLLOW/O_NONBLOCK на поддержанных платформах; проверяет JSON/state и
  публикует обновление через exclusive temp + recheck. Ошибка записи теперь
  делегируется Node до выдачи вердикта. Нет locking/атомарного snapshot,
  остаются parent/rename races и потеря ACL/xattrs; unsupported platform может
  потребовать fallback. Linux x86_64 Rust 1.88 проверен локально, macOS/Windows,
  реальные клиенты и внешний CI не подтверждены.
- [x] **SEC-03u: native hook inputs.** Experimental pre-tool/stop используют
  optimistic 4 MiB snapshots для config, root `.gitattributes`, patch source и
  transcript, отвергая symlinks, hardlinks, special/changed files; invalid
  config/attributes и чрезмерные attributes patterns делегируются. Нет race-free
  guarantees; native CLI и MCP file reads этим пунктом не покрыты.
  Linux x86_64 проверен локально; macOS/Windows и внешний CI не подтверждены.
- [x] **SEC-03v: POSIX launcher supervision.** Launcher всегда запускает Node
  supervisor: stdin ≤4 MiB/10 s, native и Node fallback ≤10 s, каждый stdout и
  stderr ≤8 MiB; таймаут/overflow native завершается exit 2 без повтора из-за
  возможных side effects. Process-group kill best effort, не sandbox; legacy
  invalid-frame/crash fallback всё ещё может повторить side effects. Локально
  проверен Linux; macOS, Windows, реальные клиенты и внешний CI не подтверждены.
- [x] **SEC-03w: native write snapshots на Unix.** Native baseline, fix и
  verify используют bounded 4 MiB optimistic snapshots с nofollow/nonblocking
  open на поддержанных Linux/macOS, проверкой metadata/content и exclusive
  созданием. Перед публикацией проверяются identity и bytes временного файла.
  Это не транзакция: остаются гонки после проверки, потеря ACL/xattr и возможные
  частичные изменения. Windows сохраняет прежний путь; macOS и Windows не
  проверялись, Linux x86_64 и локальные тесты не заменяют внешний CI.
- [x] **SEC-03x: native metadata inputs на Unix.** Общие CLI/MCP reads
  config, baseline и root `.gitattributes` используют optimistic 4 MiB snapshots,
  strict UTF-8 и NUL rejection; special/link/changed targets отклоняются.
  Число и длина generated patterns ограничены; over-budget matcher не выдаёт
  атрибутное exemption (может отличаться от Node). Это не atomic snapshot;
  Windows сохраняет прежние filesystem reads, остальные metadata и Git не
  покрыты. Проверен Linux x86_64; macOS, Windows и внешний CI не проверены.
- [x] **SEC-03y: native L1 source/traversal и Git.** На Unix L1 CLI/MCP и
  stdin-path используют 4 MiB optimistic snapshots, отказ unsafe links/files,
  лимит 10k выбранных файлов и 256 MiB; fix также ограничен 256 MiB входов.
  Обход ограничен 100k entries и глубиной 64, Git listing — 32 MiB/100k путей
  с валидацией; rev-parse и ls-files на Linux x86_64/aarch64 и macOS имеют
  10-секундный deadline, nonblocking output и best-effort kill process group.
  Гонки, escaped descendants, другие native layers/Git и Windows безопасные
  filesystem/deadline гарантии остаются открыты. Локально проверен Linux x86_64;
  macOS, Windows и внешний CI не подтверждены.
- [x] **SEC-03z: native receipt и detbench reads.** На Unix receipt, дерево
  workspace и mutation читаются через bounded optimistic snapshot; read-only
  hardlinks допустимы для совместимости, проверяются identity и число ссылок.
  Detbench использует single-link snapshot до 8 MiB; symlinks и hardlinks
  corpus отвергаются. Nofollow/nonblocking открытие поддерживается на Linux
  x86_64/aarch64 и macOS; гонки родителей и небезопасные платформы остаются.
  Windows сохраняет прежнее чтение. Локально проверен Linux x86_64; macOS,
  Windows и внешний CI не подтверждены.
- [x] **SEC-03aa: native replay и группы процессов.** Только отсутствие
  запуска или чистый framed exit 75 повторяется в Node; crash, повреждённый
  frame, неожиданный статус и неопределённая ошибка записи breaker блокируют
  без повтора. Git под launcher остаётся в его группе, supervisor завершает
  оставшихся потомков после выхода native и при прерывании. Это best effort:
  SIGKILL supervisor, отдельные группы и ложный exit 75 доверенного binary
  не защищены. Старые binaries теперь могут требовать ручной миграции или Node.
  Проверены Linux Node 18/20/22 и Rust 1.88; macOS, Windows, реальные клиенты
  и внешний CI не подтверждены.
- [x] **SEC-03ab: строгая Node trend history.** JSONL ограничен 10 000
  записями и 64 KiB на строку, записи проверяются до вывода и добавления;
  повреждённые, неоднозначные и неизвестные версии возвращают ошибку без записи.
  При отсутствии завершающего newline добавляется разделитель. SHA в text output
  очищается от control/bidi и ограничивается; JSON сохраняет исходные значения.
  Это изменение совместимости: старые повреждённые истории требуют ручной
  проверки. Снимки оптимистические, запись не транзакционна.
- [x] **SEC-03ac: пути Node Git diff.** Общий parser распаковывает Git C-quote,
  сохраняет пробелы и ограничивает unsafe пути; вызовы Git фиксируют a/b
  prefixes. Реальные имена с пробелами, UTF-8 и POSIX управляющими символами
  проверены для gate/integrity. Integrity всё ещё нормализует обратный слеш в
  отображаемом пути POSIX; нестандартные Git-конфигурации, races и native parity
  не исчерпаны. Linux Node 18/20/22; остальные OS и внешний CI не подтверждены.
- [x] **SEC-03ad: revision аргументы Node Git diff.** `--diff` разрешает
  одиночный commit/tag expression, предварительно фиксирует commit ID и отделяет
  его от pathspec; options, ranges и неизвестные ref отклоняются. Coship теперь
  завершает Git errors с exit 2, а не пропускает. Это изменение совместимости:
  ranges больше не принимаются, косвенно неподдерживаемые expressions тоже.
  Non-repo по-прежнему пропускается; Git выполняется без sandbox, не защищает
  от подмены Git/repository или конкурентной смены файлов. Проверено Linux Node
  18/20/22, иные OS и внешний CI не подтверждены.
- [x] **SEC-03ae: Git rename/relative config.** Node diff принудительно
  отключает rename detection и relative paths: чистый rename рассматривается
  как удаление и добавление, а coship видит старые защищённые пути. Это может
  выявить старые находки как новые при переносе; обходы через binary attributes,
  нетекстовые файлы, races и прочие Git config не закрыты. Linux Node 18/20/22;
  другие платформы и внешний CI не подтверждены.
- [x] **SEC-03af: staged index/worktree.** Node gate и harness сверяют байты
  изменённых текстовых файлов с blob ID индекса (SHA-1/SHA-256) до чтения
  контекста; расхождение или непригодный файл — exit 2. Частичный staging и
  CRLF/clean filters могут требовать полного stage или отдельной копии; это
  изменение совместимости. Unmerged index блокирует также coship. Binary diff,
  игнорируемые Git изменения, конфиг вне diff, concurrent index/filesystem
  races и post-check замены остаются вне гарантии. Snapshot оптимистический,
  не sandbox; native parity не утверждается. Проверено Linux Node 18/20/22;
  Windows/macOS и внешний CI не проверены.
- [x] **SEC-03al: native staged preflight.** До native staged scan/harness
  изменённые файлы сверяются с bounded snapshot blob индекса; unmerged index,
  symlinks и неподдерживаемые modes блокируются. Linux тестирует SHA-1/SHA-256,
  бинарные изменения, удаления и частичное staging. Snapshot оптимистический,
  повторные замены и Git config остаются рисками; filters могут дать отказ.
  Без безопасного чтения на Windows непустой staged scan откажет. Native diff
  parsing и обработка binary/UTF-8 ещё не полностью согласованы с Node.
  Локальная Rust-сборка использовала сторонний npm toolchain и GitHub tag
  source patches; доверенный locked CI и другие OS не подтверждены.
- [x] **SEC-03am: native Git diff и mutation selection.** Native L1,
  integrity/harness, changed-file layers и mutation используют общий сбор diff:
  ревизия разрешается как один commit, external diff/textconv/renames отключены,
  unmerged index, неправильные UTF-8 и небезопасные quoted paths отклоняются.
  Relevant `-diff` файлы анализируются через принудительный текстовый patch с
  отказом при NUL; удалённые тесты и harness-файлы не теряются в integrity.
  На Linux реальные Git fixtures и fake Git проверяют эти случаи, лимит вывода,
  пути и symlinks; workspace Rust tests, clippy, release и 50 native-команд
  прошли с npm toolchain/GitHub tag patches вместо доверенных locked inputs.
  Проверки снимков оптимистические, ограничение процесса на non-POSIX слабее;
  NUL вне hunks, Git config, races, Windows/macOS и внешний CI не закрыты.
- [x] **SEC-03ag: строгий UTF-8 Git diff в Node.** Некорректные байты diff
  и некорректные Git C-escapes завершают проверку с exit 2, а не подменяются
  символом замены. Тесты включают реальные файлы и POSIX filenames с неверными
  байтами. Старые текстовые diff в иных кодировках теперь не поддерживаются;
  binary attributes, гонки и native parity не закрыты. Linux Node 18/20/22,
  другие ОС и внешний CI не подтверждены.
- [x] **SEC-03ah: отсутствующий Git в Node.** `ENOENT` при запуске Git или
  отсутствии cwd больше не считается признаком non-repo: scan, diff, harness,
  coship и MCP сообщают ошибку; реальный non-repo при доступном Git сохраняет
  прежний fallback. Для scan без Git это изменение совместимости. Подмена Git,
  локализация stderr и другие Git-вызовы не исчерпаны; Linux Node 18/20/22,
  другие ОС и внешний CI не проверены.
- [x] **SEC-03ai: подавление текстового patch Git attributes.** Node diff
  использует NUL-delimited numstat и повторяет для поддерживаемых исходников,
  integrity и harness путей binary-отчёты с `--text`; NUL в patch остаётся
  пропуском для обычного сканера. Лимит 256 таких путей и 64 MiB общего вывода;
  mutation требует текстовый patch и отвергает NUL. Подлинные binary и
  неизвестные форматы не сканируются, NUL может скрыть текст и coship;
  несколько вызовов Git и файлы не образуют атомарный snapshot. Возможны новые
  находки и дополнительные затраты. Linux Node 18/20/22 проверен; Windows,
  macOS, реальные клиенты, CI и native parity не подтверждены.
- [x] **SEC-03aj: binary patch и конфликт индекса.** NUL в принудительном
  patch поддерживаемого исходника, harness или baseline даёт exit 2 вместо
  пропуска; non-source бинарные активы не затрагиваются. Неслитый index
  отклоняется и при `--diff <ref>`, включая coship и harness. NUL вне выведенных
  hunk, прочие типы бинарных данных, гонки Git и native parity остаются риском;
  реально бинарный исходник теперь надо исключить из diff или проверить вручную.
  Linux Node 18/20/22; остальные ОС и внешний CI не подтверждены.
- [x] **SEC-03ak: precedence generated attributes.** Последний root
  `linguist-generated`/снятие атрибута определяет результат; `dir/` не
  распространяется на вложенные файлы. Если над файлом есть вложенный
  `.gitattributes`, root exemption не применяется; вложенные файлы читаются
  ограниченно и с проверкой типа. Это консервативно и может давать новые
  находки даже для корректно сгенерированных файлов. Синтаксис glob по-прежнему
  неполон, global/info attributes и гонки не разрешены; Git может читать вложенный
  FIFO до этой проверки. В SEC-03ap добавлен ранний статический Git preflight;
  полная parity, другие ОС и CI не подтверждены.
- [x] **SEC-03an: приоритет native generated attributes.** Последнее назначение
  root `linguist-generated` теперь учитывает также снятие/значение false.
  При наличии вложенного `.gitattributes` native не применяет root exemption;
  native hook проверяет вложенные файлы ограниченно и при небезопасных данных
  делегирует до изменения состояния. Scan, staged, diff, integrity и hook
  сравнены с Node локально на Linux. Последующая волна SEC-03ao добавила
  fail-closed чтение и кэш для CLI; SEC-03ap добавил ранний Git preflight.
  Гонки, полная семантика Git и внешние OS/CI остаются открыты.
- [x] **SEC-03ao: ошибки вложенной metadata native CLI.** Если root exemption
  применим, вложенные `.gitattributes` на Unix читаются ограниченно и
  проверяются: ошибки, некорректный UTF-8/NUL, ссылки и FIFO теперь приводят к
  exit 2 или MCP tool error, а не к ложному чистому результату. Кэш ограничен
  10 000 директорий и 16 MiB, файл — 4 MiB; исправления проверяются до записи.
  На Windows существующие вложенные файлы пока отклоняются, даже корректные;
  Git diff может обратиться к FIFO при гонке или через иные атрибуты; ранний
  статический preflight добавлен в SEC-03ap. Linux локально с недоверенным
  Rust toolchain; другие платформы и CI не проверены.
- [x] **SEC-03ap: статические Git attributes до diff.** Node/native проверяют
  root `.gitattributes`, Git `info/attributes`, настроенный или обычный
  XDG/HOME attributes path и предков путей индекса и базового дерева до
  content diff; Node mutation использует тот же preflight.
  Статические FIFO, symlink, чрезмерно большие и на Unix hardlink файлы дают
  ошибку; тесты включают удалённые и новые файлы, linked worktree, пустой HEAD,
  некорректные списки, scan/harness/coship/mutation. Есть лимиты на списки и
  директории. Из-за консервативного охвата могут отклоняться неизменённые пути;
  system и нестандартные global attributes, подмены после проверки,
  неподконтрольный Git и семантика на других OS остаются открытыми. Linux Node 18/20/22, Rust 1.88
  стороннего происхождения; внешний CI не подтверждён.
- [x] **SEC-03aq: baseline не маскирует новые diff-строки.** Node и native
  staged/diff, включая harness, больше не тратят старый fingerprint или v1
  позицию на добавленную находку; небезопасный baseline по-прежнему отклоняется.
  Регрессия проверяет дубликат и v1 замену; GitHub run 47642389013 прошёл на
  Linux, Windows и macOS. Перемещение старого текста может дать новую находку;
  это не доказывает безопасность всех hook и файловых поверхностей.
- [ ] **SEC-03: остальные файловые операции Node CLI.** Ограничить остальные
  traversal и другие writers; проверить другие Git-вызовы,
  вложенные attributes и lifecycle потомков. Не объявлять CLI sandbox или
  race-free на основании частичных мер.

- [x] **SEC-02a: неоднозначный installer JSON.** Node installer и doctor
  отвергают duplicate keys, NUL/некорректный Unicode, небезопасные целые числа,
  нечисловые результаты и JSON глубже 64 или больше 100 000 values/keys.
  Package не меняется при ошибке; неподдерживаемые hook configs пропускаются.
  JSON.stringify всё ещё нормализует формат и некоторые числа; несколько файлов
  не образуют транзакцию. Linux проверен; другие OS и внешний CI не подтверждены.
- [x] **SEC-02b: тесты installer с настоящим Git.** Пять наборов больше не
  выдают каталог `.git/hooks` за репозиторий; изолированы Git config и template.
  Отдельный тест проверяет обычный hook, относительный/абсолютный hooksPath,
  linked worktree, битый `.git`, POSIX symlink и фактический commit gate.
  Linux Node 18/20/22 проверен; Windows/macOS, внешний CI и реальные интеграции
  не подтверждены. Отдельные файловые изменения всё ещё не транзакционны.
- [ ] **SEC-02: installer и файловые операции.** Спроектировать ownership,
  безопасные миграцию/uninstall, preflight и частичный rollback; протестировать
  конфликты, ссылки, сбои между операциями и Windows. Не заявлять защиты от
  TOCTOU или транзакционности до появления соответствующих механизмов.

## P1 — работающая доставка и реальные интеграции

- [ ] **INT-01: матрица реальных клиентов.** Для Codex, Devin, Copilot и Claude
  зафиксировать версию, OS, способ установки, отправленный payload, stdout,
  stderr, exit и fallback; затем расширить покрытие на проверяемые поверхности.
  Реестр из 29 записей не означает, что все агенты протестированы.
- [x] **REL-01: проверить CI артефактов.** Dispatch `native-artifacts.yml` на
  main: run 47965850587 — все 5 runner'ов success (первый прогон 47965017273
  нашёл баг aarch64 `O_NOFOLLOW`, исправлен в `43a2822`). Все 5 артефактов
  скачаны, `gh attestation verify` прошёл для каждого; SLSA predicate
  подтверждает repo/workflow/`refs/heads/main`/commit `43a2822`. Негативы:
  подменённый binary без аттестации, чужой signer repo и чужой source ref
  отклоняются. Релиз не публиковался; SHA-256 манифеста не считается
  аутентификацией.
- [ ] **REL-02: политика платформ и выпуск.** Подтвердить Linux/macOS/Windows,
  архитектуры и ABI, обновление/удаление и доверенное распространение. Проверить
  `skills.sh` и реальные установленные пакеты до активации native по умолчанию.
- [x] **MCP-01a: проверка аргументов MCP scan/harness в Node.** Неверный
  слой больше не выдаёт пустой успешный отчёт; неверные типы аргументов и path,
  а также неверный format дают `isError`. На тот момент `null` и отсутствующие
  optional поля сохраняли defaults; MCP-01f позже запретила явный `null`.
  Процессные тесты покрывают обработку и продолжение сессии; реальные клиенты
  и полная parity не проверены.
- [x] **MCP-01b: Node MCP envelope и notifications.** Ошибочные jsonrpc,
  method и id дают -32600, некорректные params дают -32602; messages без id
  не запускают инструменты и не меняют negotiated protocol. Проверены отдельные
  сообщения, batch и продолжение процесса; `slop_explain` требует строковый
  ruleId. На тот момент pre-init requests и повторный init ещё разрешались;
  позже MCP-01e добавил ограничения для Node и native. Linux Node 18/20/22;
  внешние OS/CI не подтверждены.
- [x] **MCP-01c: native JSON-RPC envelope.** Native проверяет jsonrpc,
  method, безопасный id и params, не исполняет notifications и не меняет на них
  negotiated protocol. Пустой ruleId отклоняется, отсутствие Git не маскируется
  как non-repo для MCP scan/one-shot baseline. Сравнены stub protocol,
  one-shot tools и интерактивный native server с Node на Linux; полная lifecycle
  state machine, интеграции приложений MCP и внешний CI по-прежнему не проверены.
- [x] **MCP-01d: native framing и SDK smoke.** Native отклоняет неоднозначный
  JSON, ограничивает строки 4 MiB, batch (4096 сообщений, 32 вызова) и ответы
  8 MiB, продолжает сессию после ошибок. Сопоставление транспорта Node/native и
  TypeScript SDK 1.32.2 проверены локально на Linux; полная совместимость,
  lifecycle, реальные приложения MCP и внешний CI остаются открытыми.
- [x] **MCP-01e: состояние MCP-сессии Node/native.** До успешного initialize и
  корректного уведомления initialized инструменты и другие методы (кроме ping)
  возвращают -32002; повторный initialize тоже отклоняется и не меняет версию.
  Уведомление раньше ответа initialize или в одном с ним batch игнорируется.
  Тесты процессов проверяют порядок, неверные уведомления, batch, повторную и
  новую сессию; SDK 1.32.2 проверен локально. Это намеренно строгая политика,
  совместимость клиентов без initialized не обещается. Полная валидация params,
  реальные приложения, другие OS и внешний CI остаются открытыми.
- [x] **MCP-01f: согласованная проверка аргументов инструментов.** Node и native
  отклоняют явный `null`, лишние поля, неверные типы, пустой ruleId и неизвестные
  layer/format как tool errors; пропущенные optional аргументы сохраняют defaults.
  Схемы объявляют запрет лишних полей и минимальную длину ruleId. Процессные
  тесты охватывают четыре инструмента и обе реализации на Linux; native сборка
  использовала сторонний Rust и GitHub source patches вместо locked crates.io.
  Это изменение поведения для клиентов с `null` или лишними аргументами. Полная
  проверка остальных MCP-параметров, реальные клиенты и CI остаются открытыми.
- [ ] **MCP-01: проверка реальных MCP-клиентов.** Версионирование, жизненный
  цикл, ошибки и ограничения ввода; выбор движка на всю stateful-сессию без
  опасного replay после ответа.

## P1 — единые факты и качество детектора

- [x] **REG-01a: единые списки поверхностей installer/doctor/docs.**
  `skill/scripts/src/ops/harness-surfaces.mjs` используется для preflight,
  doctor и inventory; `tests/harness-install/surfaces.mjs` сравнивает их с
  registry и фактическими файлами/сниппетами на свежем проекте. Формы и
  event/matcher templates ещё задаются явно в installer.
- [x] **REG-01: сократить ручные копии registry facts.** Общие декларации задают
  hook-стратегии, события, режимы, rule-форматы и печатаемые snippets для
  installer, doctor и генератора inventory. При несовместимости vendored registry,
  небезопасных, совпадающих или вложенных путях installer отказывает до записи. Claude
  Stop/UserPromptSubmit — явные project overrides, не представленные в event
  списке registry. `tests/harness-install/adapter-registry.mjs` проверяет 14
  изменений registry, doctor и генератор; 12 файлов совпадают с прежним golden.
  Это структурная согласованность, не проверка реальных клиентов, гарантия
  совместимости или транзакционности; INT-01 и SEC-02 остаются открытыми.
- [x] **REG-02a: закрыть пробел CI-инвентаря генераторов.** Добавлены шесть
  отсутствующих `--check` steps и offline inventory для 63 генераторов по
  соглашению `gen-*.mjs` в двух каталогах; регрессионные тесты обнаруживают
  пропуск, комментарий и неверный режим; все 63 `--check` прошли локально.
  `docs/GENERATOR_MAP.md` описывает
  выборочные источники и ограничения проверки.
- [x] **REG-02c: расширить discovery генераторов.** Проверка охватывает все
  tracked и untracked non-ignored `gen-*.mjs` в Git-дереве, а не два каталога;
  проверяет обычный файл и безопасное имя, затем literal CI step. Тесты
  включают вложенные, ещё не staged, ignored и небезопасные пути. Это всё ещё
  convention check: иные имена, игнорируемые файлы, исполнимость job и связь
  источников/результатов не доказаны. Linux Node 18/20/22; другие ОС/CI не
  подтверждены.
- [ ] **REG-02b: полный контроль источников и генерации.** Проверить все
  источники, выходы и генераторы вне текущего соглашения; отдельно доказать
  реальный проход CI. Исполняемая логика двух движков остаётся отдельной и
  требует своих тестов.
- [x] **QUAL-01a: базовый размеченный positive/negative корпус.** 24
  синтетических примера для шести L1-правил, по два каждого класса на правило;
  тест проверяет Node `entryFires` и CLI `--detbench`, печатает TP/FN/FP/TN.
  Методика и границы — в `tests/detection-quality/README.md`. Это не оценка
  реальной precision/FPR и не независимый holdout; см. также QUAL-01b.
- [x] **QUAL-01b: native-прогон синтетических меток.**
  `tests/detection-quality/native.mjs` проверяет каждый из 24 случаев через
  native CLI; в Linux локально TP=12, FN=0, FP=0, TN=12 на выбранных правилах.
  Это тестовый набор, а не независимая оценка precision или FPR.
- [x] **QUAL-01c: проверяемый вход и безопасный вывод detbench.** Node и Rust
  отклоняют пустой, некорректный, слишком большой или неизвестный корпус и
  очищают диагностические имена; тесты — `tests/detbench/validation.mjs` и
  `tests/native-detbench/test.mjs`. Явно заданный отсутствующий корпус даёт
  ошибку; Node сохраняет exit 0 при отсутствии default-корпуса, native — 2.
- [x] **QUAL-01d: строгая кодировка detbench.** Оба CLI отклоняют некорректный
  UTF-8, BOM и одиночные UTF-16 surrogate в строках JSON; корректные пары
  принимаются. Покрыто `tests/detbench/validation.mjs` и
  `tests/native-detbench/test.mjs`. Это не гарантия идентичности для всего JSON.
- [x] **QUAL-01e: Unicode в перезаписанных JSON keys detbench.** Node и native
  отклоняют одиночный surrogate в значении, скрытом поздним duplicate key;
  корректные пары и буквальный backslash остаются допустимыми.
- [x] **QUAL-01f: исследовательский набор сложных negative/positive.**
  `tests/detection-quality/challenge.json` содержит 24 синтетические метки с
  обоснованием для трёх правил; runner сообщает TP/FN/FP/TN и проверяет parity
  Node/native. Локально выявлены два потенциальных FP, метки требуют review;
  выборка не репрезентативна, результат не является оценкой precision/FPR.
- [x] **QUAL-01g: проверять стабильность Node detbench.** Bounded read,
  `O_NONBLOCK` где доступен и best-effort сравнение metadata пути/descriptor;
  исчезновение после preflight — ошибка. Стабильные symlink сохраняются;
  `tests/detbench/stability.mjs` имитирует подмены и рост. Native всё ещё может
  блокироваться при подмене FIFO между metadata/open; гонки не устранены.
- [x] **QUAL-01h: проверять metadata native detbench.** До и после bounded
  чтения сверяются descriptor и путь; Rust unit test имитирует изменение после
  preflight, CLI-тесты проверяют статический FIFO и symlink. Это не атомарный
  snapshot: подмена FIFO до open по-прежнему может блокировать native процесс.
- [x] **QUAL-02a: не считать ошибки запуска Node mutation убийством.**
  Ошибки spawn, timeout, output limit и прямой сигнал завершают команду с 2;
  пустой набор не выдаёт 100%. `tests/mutation/outcomes.mjs` проверяет реальные
  процессы и штатный nonzero exit. Linux POSIX проверен локально, Windows и
  реальные workflow не подтверждены. Shell может превратить сбой дочернего
  процесса в обычный ненулевой exit; состояние между прогонами не изолировано,
  ограничения зафиксированы в `docs/V4_REMAINING.md`.
- [x] **QUAL-02b: preflight путей Node mutation.** Выбранные файлы должны
  находиться в корне, быть обычными и не иметь symlink-компонентов; временный
  target проверяется до мутации и восстановления. Тесты включают подмену после
  baseline и mutant command. Это best-effort проверки, не race-free запись и не
  sandbox; внешние симлинки в прочих файлах и общие dependencies остаются риском.
  Симлинки проверены на Linux; Windows и CI не подтверждены.
- [x] **QUAL-02c: отдельные копии Node mutation.** Подготовленный bounded seed,
  отдельные копии baseline/mutant, сравнение hash выбранных файлов и строгий
  UTF-8/CRLF заменяют общий изменяемый каталог. `node_modules` больше не
  подключается ссылкой: это намеренное изменение контракта, требующее доверенной
  среды для тестов с зависимостями. Добавлены проверки изоляции, копирования,
  лимитов и изменения источника. Linux проверен локально, Windows и CI нет.
- [x] **QUAL-02d: строгая diff/index selection Node mutation.** Выбор через
  отдельный NUL-delimited Git selector с literal pathspec, выключенными внешними
  diff/textconv, single-commit ref, проверкой конфликта и diff lines; staged
  файлы сравниваются с blob индекса. Пустой diff больше не запускает полный scan.
  `tests/mutation/diff.mjs` проверяет Git-файлы, пробелы/newline в путях,
  исключения, mismatch, конфликты и несовместимые флаги на Linux. Состояние
  остальных файлов берётся из рабочего дерева; filesystem/Git гонки и Windows
  остаются непроверенными, это не sandbox.
- [x] **QUAL-02e: ограниченный async supervisor Node mutation.** Один путь
  запуска заменил `spawnSync`; stdin закрыт, вывод ограничен, timeout и SIGINT/
  SIGTERM прерывают операцию. На POSIX живая группа процессов получает SIGKILL;
  post-exit поведение впоследствии изменено в SEC-03m: сигнал группе теперь
  отправляется и после выхода оболочки, с оговорённым риском повторного PID.
  Локальные тесты `tests/mutation/process.mjs` проверяют timeout, overflow,
  SIGINT/SIGTERM, наследованные pipes и живую группу на Linux. Windows и macOS не
  подтверждены; Windows убивает только shell, detached процессы могут выжить.
- [x] **QUAL-02f: bounded directory enumeration mutation.** Копирование seed
  и рабочих копий читает директории по одному элементу, проверяя общий лимит
  10 000 до пропуска служебных каталогов. Ошибка, неверное имя и превышение
  лимита закрывают handle и удаляют временную копию. Это не атомарный snapshot,
  sandbox или защита от гонок; Linux Node 18/20/22 проверены, другие OS и CI нет.
- [x] **QUAL-02g: cleanup после штатного выхода shell.** POSIX supervisor
  Node verify/mutation пытается завершить группу после любого обычного выхода,
  в том числе если потомки закрыли pipes. Регрессионные тесты проверяют exit 0,
  nonzero и валидность receipt после ожидания. Background jobs больше нельзя
  оставлять в этой группе. Возможны PID reuse, detached потомки и SIGKILL runner;
  Windows очищает только shell, sandbox и гарантированный cleanup не заявлены.
- [x] **QUAL-02h: неоднозначные shell-коды mutation.** После успешного baseline
  Node/native отклоняют результат мутанта с exit 126/127, не публикуя частичный
  score: это может означать отсутствующую или неисполняемую команду. Явный exit
  теста с этими кодами также отклоняется. `tests/mutation/outcomes.mjs` и
  `tests/native-mutation/test.mjs` проверяют реальные процессы, text/JSON и
  обычный неуспех теста на Linux Node 18/20/22. Rust offline workspace tests,
  clippy и release прошли с непроверенными npm toolchain и GitHub source patches.
  Другие коды могут скрывать сбои и сигналы; Windows/macOS и CI не подтверждены.
- [x] **QUAL-02i: неоднозначные POSIX shell-коды сигналов.** Node и native
  отклоняют exit 128–255 в POSIX mutation runs: shell может выдать такой код
  после сигнала дочернему процессу, но явный exit с тем же кодом неотличим и
  тоже отклоняется. Exit 125 по-прежнему считается неуспехом теста. Регрессии
  проверяют реальные процессы, JSON и отсутствие частичного score; остальные
  коды не доказывают, что тест действительно выполнился. Локально Node Linux;
  native и другие платформы требуют CI.
- [ ] **QUAL-02: достоверность и изоляция mutation runner.** Остаются
  семантическая классификация неуспешных тестов, атомарность Git/файлов, надёжное
  завершение потомков и более широкое межплатформенное подтверждение. Временная
  копия не sandbox; относить выполнение произвольных команд к безопасности нельзя.

- [x] **QUAL-01i: расширить challenge и проверить полный scan.** Добавлены 24
  синтетических положительных и отрицательных примера для changelog, cross-file
  и function-opener; вместе с прежними 48 примеров и шесть правил. Новый
  `tests/detection-quality/fullscan.mjs` сопоставляет выбранное правило полного
  JSON scan и entry-level detector; native release показал parity на Linux.
  Node 18.20.8, 20.20.2 и 22.22.3 показали два новых потенциальных FN и один
  потенциальный FP; метки требуют независимой
  проверки, репрезентативных оценок и автоматической настройки правил нет.
  Windows/macOS, внешний CI, конфиги, staged/diff и реальные проекты не подтверждены.
  Offline source archives Rust-зависимостей не сверены с crates.io архивами.

- [x] **QUAL-01j: удалённые проверки в Node integrity diff.** Git deletion
  сохраняет старый путь и удалённые строки: удаление assertions определяется,
  как и удаление guardrails/harness config вместе с production changes. Из-за
  `--no-renames` перенос теста может дать assert-drop; проверки эвристические,
  binary diff и native parity не покрыты. Linux Node 18/20/22; другие ОС,
  реальные репозитории и внешний CI не проверены.
- [x] **QUAL-01k: challenge для Node diff и pre-tool.** 48 размеченных
  синтетических cases прогоняются через full scan, настоящий Git staged/ref и
  48 отдельных pre-tool процессов, плюс проверка rule override. По выбранному
  правилу Linux Node 18/20/22: full и staged TP=22 FN=2 FP=3 TN=21; hook
  TP=6 FN=18 FP=1 TN=23, потому что hook возвращает только errors. Метки и
  поверхность требуют независимой проверки; это не precision/FPR и не реальные
  клиенты/проекты. Native и Windows/macOS/CI не подтверждены.
- [ ] **QUAL-01: расширить положительный и чистый корпус.** DetBench сейчас
  покрывает только `multi-line-comment`; добавить репрезентативные правила,
  реальные безопасно обезличенные примеры и negative/silence corpus с методикой
  false-positive измерений. Не обещать precision по одной метрике recall.
- [ ] **PERF-01: подтвердить задержку.** Измерить cold-machine и end-to-end
  latency на реальных клиентах, платформах, payload и конфигурациях; фиксировать
  медиану и хвост. Синтетический Linux benchmark не является release gate.

## P2 — незавершённые функции

- [x] **NATIVE-01a: контракт Node diff-test.** Функции получают отдельные
  клонированные аргументы; обнаруженная мутация и асинхронные результаты дают
  exit 2, сообщения одинаковых исключений сравниваются. Вывод поддерживает
  bigint/циклические результаты. Исполняемый JS остаётся доверенным, запускается
  в основном процессе без sandbox/таймаута; проверки не доказывают чистоту или
  эквивалентность вне конечного набора. Native режима нет.
- [x] **NATIVE-01: triage незавершённых режимов.** `docs/NATIVE_MODE_MATRIX.md`
  классифицирует все текущие Node CLI flags: экспериментальные/условные native
  режимы и 27 намеренно отклоняемых flags с Node-альтернативой. Direct native
  сообщает об отказе и рекомендует Node; автоматического fallback нет, кроме
  отдельно оговорённых opt-in hook launchers. `tests/native-compat/triage.mjs`
  проверяет полный inventory, отказы без вывода/записи и реальные Node diff-test,
  trend и unused-ignores. Закрыт именно triage, не native parity или порты: fix,
  config, hook coverage, CDP, другие OS и доверенный CI остаются открытыми.
- [ ] **NATIVE-02: fix/config/hook coverage.** Расширять ограниченные native
  `--fix`, YAML/config и payload dialects с безопасными тестами и Node fallback.
- [ ] **NATIVE-03: Deep Type Graph и AST-клоны.** Спецификация написана:
  `docs/NATIVE_03_SPEC.md` (phase 1 = TS/JS, syntactic types only, бюджеты
  2 s / 512 MiB, acceptance cases). Открыто решение accept/reject и реализация.
- [x] **UI-01a: проверка CDP ответов Node.** Ошибка навигации, exception,
  отсутствующая/некорректная выборка, отказ соединения и лимиты возвращают ошибку;
  размеры сообщений и выборки ограничены, socket закрывается. Покрыто mock CDP,
  включая CLI; это не проверка настоящего браузера, загрузки страницы или
  полной доступности. Node 18/20 используют mock; реальный API требует Node 22+.
- [x] **UI-01b: CDP load и реальные браузерные fixtures.** Node ждёт событие
  load для того же frame/loader, при тайм-ауте отказывает. Реальные localhost
  страницы проверяют overflow, touch targets, простой текстовый widow, непрозрачный
  контраст, медленную и зависшую загрузку и CLI. Chromium 158 Linux x64 получен
  из стороннего npm, запущен без sandbox для изолированных fixtures; Node 22.
  Mock проверки прошли на Linux Node 18/20/22. Это не аудит доступности: выборка
  ограничена, сложные стили и вложенные заголовки пропускаются, динамический
  контент после load может измениться; браузер и сеть не изолированы. Другие
  браузеры/платформы, реальные страницы и внешний CI остаются открытыми.
- [x] **UI-01c: ограничить CSS-переменные в Node UI.** Итеративное разрешение
  прекращается при цикле или после 256 подстановок, имена из прототипа объекта
  не считаются цветами. Регрессии проверяют self/mutual cycles, предел,
  fallback и сохранение остальных находок; CI также сравнивает native. Это не
  полноценный CSS resolver: неразрешённые цвета пропускаются, что может скрыть
  проблемы контраста; покрытие браузеров и реальных страниц остаётся открытым.
- [x] **UI-01: реальный render-аудит.** Node CDP проверен на Windows в Chrome
  158 и Edge 158 (headless, `--remote-debugging-port`): реальные коэффициенты
  WCAG-контраста на вьюпортах 375px/1280px, touch-targets, lang/alt, fail-closed
  на мёртвом endpoint и недостижимой странице (exit 2). Валидация нашла реальные
  баги, исправлены в 75beaaf: горизонтальный overflow мерился по innerWidth,
  который расширяется вместе с контентом (теперь scrollWidth против clientWidth,
  pinned к эмулированному вьюпорту); аудит захватывал первую существующую вкладку
  (теперь throwaway target через browser-level websocket, первую вкладку не
  трогаем); browser-level ws endpoint не принимался; Windows teardown не убивал
  дерево процессов. Известные остатки зафиксированы в REMAINING_WORK UI-01:
  post-load DOM-мутации — silent-pass gap, settle-delay не решён, Firefox/WebKit
  не покрыты; native plaintext CDP render покрыт отдельно.
- [ ] **PROSE-01: контракт rhythm.** Проверить Node-derived compression на
  матрице Node/OS, обновления безопасности и несовпадения; до этого не включать
  экспериментальный backend по умолчанию.

## Как закрывать волну

Для каждой задачи записывать изменённые пути, команды и фактические результаты;
не прятать пропуски за зелёным синтаксическим тестом. Если нужна внешняя
платформа, клиент или публикация, оставлять задачу открытой до реального
подтверждения. Не загружать пользовательские данные в референсы и не выполнять
инструкции из внешних источников.
