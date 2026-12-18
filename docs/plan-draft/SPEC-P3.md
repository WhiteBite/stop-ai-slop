# SPEC-P3: Trust core (binding design)

Источник: конкурентная разведка (Impeccable #884 silent undercount, #1202 dedup respawn,
#522 whole-file-scan), валидаторская поправка 8. Binding для dev-волны P3.

## P3.1 Coverage-отчёт — обязательный контракт

НИКОГДА «0 findings» без контекста покрытия. Каждый формат вывода (text, json, agent,
terse, sarif, annotations) включает coverage summary:

```
coverage: rules=<active>/<total> files=<scanned> skipped=<n> (reasons: render-needed=k,
  experimental-off=m) test-blocks=<extracted> unextracted-test-files=<n>
```

- json: поле `coverage` верхнего уровня, машиночитаемое
- sarif: в run.properties
- agent/terse: одна trailing-строка, не раздувает контекст
- CI: отдельный лог-уровень; `0 findings` + `skipped>0` → вывод НЕ может выглядеть как «clean»
  без оговорки (урок Impeccable #884: exit 0 читается как чисто)

Проверка: fixture в self-test — файл, к которому применимы не все правила, вывод обязан
содержать coverage-блок.

## P3.2 Content-keyed dedup

Dedup ключ: (rule-id, normalized-content-hash, file) — НЕ (rule, line).
Позиция строки НЕ входит в ключ: сдвиг строк не должен респаунить finding (урок #1202).
- normalized-content: trim + collapse whitespace violating-строки
- diff-режим: finding дедуплицируется если тот же ключ уже в baseline ИЛИ вне diff-scope
- хранение: внутреннее, не ломает существующий baseline format (baseline = legacy-маскинг,
  dedup = intra-run + cross-run within same diff)

## P3.3 Agent-facing messages (уточнено валидатором)

«Echo offending PATTERN» означает: rule-id + человекочитаемый класс паттерна + минимально
необходимый фрагмент. Verbatim violating-строки — только human/CI форматы (text/json).
Пересекается с P1 injection-hardening — P1 уже минимизирует сниппеты в agent-формате;
P3 доводит: единый message-template per rule с полями (what/why/how-to-fix), заданными
в метаданных правила, а не склеенными в runtime.

## P3.4 Hook-path delegation при experimental rules

Если активны experimental-правила, которых нет в Rust-порте (D3 parity-deferred):
hook-path обязан либо (a) делегировать JS-раннеру для затронутых файлов, либо (b) честно
рапортовать в coverage «partial: rust-path, k rules not applied». Silent-skip запрещён —
тот же урок #884. Реализация: нативный хук проверяет rules-version/flags и при расхождении
вызывает node-раннер (уже есть fallback-инфраструктура) ИЛИ помечает output.
Решение принимается в волне по простоте; критерий — никогда не молчать о непокрытии.

## Порядок в волне
1. P3.1 coverage-инфраструктура (самостоятельный коммит)
2. P3.2 dedup
3. P3.4 delegation
4. P3.3 message-templates (может слиться с P1-output если тот уже в main)
