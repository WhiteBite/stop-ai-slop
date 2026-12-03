# Выборочная карта референсов и реализации

Эта карта связывает **идеи, приписанные источникам в исследовательском
`docs/ROADMAP.md`**, с нашим кодом и тестами. Она не утверждает, что мы
реализовали все функции источников, скопировали их код или независимо
подтвердили каждое утверждение roadmap. Тесты указывают на проверяемые
сценарии, а не на полную совместимость. Полный аудит источников, версий и
лицензий остаётся задачей REF-03 в `docs/BACKLOG.md`.

## Выборочные идеи

| Идея и указанный в roadmap источник | Наша реализация и проверка | Граница |
| --- | --- | --- |
| UI content/wiring lock — [Nutlope/hallmark](https://github.com/Nutlope/hallmark) | Node: `skill/scripts/src/layers/ui/snapshot.mjs` и `skill/scripts/selftest/checks/v32-ui-layer.mjs`; native: `crates/slop-ui/src/snapshot.rs`, `crates/slop-cli/src/ui_snapshot.rs`, `tests/native-ui-snapshot/test.mjs` | Статическое извлечение regex не доказывает работоспособность UI. Native отклоняет часть путей и режимов; CDP в native нет. |
| Design-system checks и контекст — [shadcn-ui/lint](https://github.com/shadcn-ui/lint), [pbakaus/impeccable](https://github.com/pbakaus/impeccable) | Node: `skill/scripts/src/layers/ui/checks.mjs`, `tokens.mjs`, `wcag.mjs`; native: `crates/slop-ui/src/checks.rs`, `project.rs`, `color.rs`; `skill/scripts/rust/test-native-ui.mjs` | Тестовый корпус не подтверждает все правила, варианты компонентов или работу на произвольной дизайн-системе. Реальный браузер и клиенты требуют отдельной проверки. |
| Mutation testing и receipt — [jremick/anti-slop](https://github.com/jremick/anti-slop) | Node: `skill/scripts/src/layers/verify/mutate.mjs`, `receipt.mjs`; native: `crates/slop-cli/src/mutation.rs`, `verify.rs`, `receipt.rs`; `tests/native-mutation/test.mjs`, `tests/native-mutation/diff.mjs`, `tests/native-verify/test.mjs`, `tests/native-receipt/test.mjs` | Native mutation копирует рабочее дерево, а не полный индекс; команды не sandboxed. V1 receipt использует unkeyed SHA-256 и не подтверждает авторство или реальность запуска. |
| Reward hacking и поведенческие сравнения — [nbn07/proctor](https://github.com/nbn07/proctor) | Node: `skill/scripts/src/integrity/reward.mjs`, `skill/scripts/src/layers/verify/difftest.mjs`; native: `crates/slop-integrity/src/reward.rs`; `skill/scripts/selftest/checks/v31-security-reward.mjs`, `skill/scripts/selftest/checks/v33-verify-prose-epistemic.mjs` | Native `--diff-test` не реализован. Наличие нескольких аналогичных проверок не означает эквивалентность покрытия или precision оригинала. |
| Fresh-context review и handoff — [google/elephant-goldfish-model](https://github.com/google/elephant-goldfish-model), [mattpocock/skills](https://github.com/mattpocock/skills) | `skill/companions/elephant-goldfish-review.md`, `skill/companions/anti-rationalization-cleanup.md`; проверка наличия и базовых сценариев в `skill/scripts/selftest/checks/v33-verify-prose-epistemic.mjs` | Это инструкции, а не автоматический запуск изолированного субагента. Поведение зависит от клиента и модели; независимость контекста нужно подтверждать в реальном harness. |
| Эпистемика и falsification — [o3co/agent-fcot](https://github.com/o3co/agent-fcot) | `skill/companions/thinking-epistemic.md`, `skill/scripts/src/layers/epistemic/` и native stop/prompt guard в `crates/slop-cli/src/stop_guard.rs`, `prompt_guard.rs`; `tests/native-hook/stop-guard.mjs`, `tests/native-hook/prompt-guard.mjs` | Проверки ограничены перечисленными текстовыми паттернами. Они не измеряют достоверность всех утверждений и не гарантируют качества рассуждений. |
| Детектор русской и английской slop-прозы — [ilyautov/humanizer-ru](https://github.com/ilyautov/humanizer-ru), [talkstream/ru-text](https://github.com/talkstream/ru-text) | `skill/scripts/src/layers/prose/checks.mjs`, `crates/slop-prose/src/`, `skill/scripts/rust/test-native-prose.mjs` | Не эквивалентен оригинальным проектам; native rhythm требует экспериментального feature и проверки матрицы Node/OS. |
| Архитектура, клоны и drift | `skill/scripts/src/arch/`, `clone/`, `drift/`; native crates `crates/slop-arch/`, `crates/slop-clone/`, `crates/slop-drift/`; `skill/scripts/rust/test-native-arch.mjs`, `test-native-clones.mjs`, `test-native-drift.mjs` | Граф типов и AST-клоны из планов не реализованы. `--drift` не подтверждает достоверность внешних ссылок, research-атрибуций или исторических цифр. |

## Что проверено в этой волне

- Для 21 ссылки вида `owner/repo`, которые в roadmap указывали на другое место,
  запрошены GitHub repository metadata и использованы возвращённые канонические
  URL. Для одного переименованного репозитория обновлена и подпись. Доступность
  в будущем и содержательные утверждения этим не проверены.
- `node skill/scripts/check-reference-links.mjs` проверяет только синтаксическое
  соответствие подписи `owner/repo` прямому GitHub URL в `docs/ROADMAP.md`.
  `node tests/reference-links/test.mjs` проверяет правила этого offline-гейта.
- До дальнейших внешних заимствований нужны зафиксированные версия/commit,
  лицензия и проверка первоисточника. Генераторы и тесты нашего кода не заменяют
  этот аудит и не подтверждают численные заявления roadmap.
