# SPEC-P4: Test-slop detection layer (binding design)

Источник: wave-3 разведка (17-паттерн каталог, precision ratings), валидаторские поправки 2-3.
Статус: binding spec для dev-волны P4. Отклонения от spec требуют причины в отчёте волны.

## 1. Архитектура

Новый слой `src/layers/test/` по образцу существующих layers. НЕ расширять rules.mjs —
test-правила работают на per-test-block единицах, не per-line. Это новый класс правил:

```
test-rule := {
  id: "test/<name>",
  severity: "warning" при рождении (D2),
  experimental: true при рождении (D3),
  check(block, fileContext) -> finding[] 
}
```

Co-ship: `src/layers/**` уже покрыт расширением гейта (P0-A).

### Extraction (пер-test-block)

Лёгкий структурный анализ, НЕ полный AST и НЕ regex-per-line:
- Brace/paren-balanced сканирование для JS/TS: callee-set `it|test|describe|context|specify|suite`
  + модификаторы (.only/.skip/.each/…), вложенность describe.
- Python: indent-based, `def test_*` + `class Test*` методы.
- Каждый блок: {kind, name, bodyLines, startLine, asserts[], framework-hints}.
- Extraction сам по себе zero-dep, fail-soft: нераспарсенный блок не валит скан.

### Unextracted-coverage (валидатор #3 — обязательно)

Файл, попавший в test-glob, из которого извлечено 0 блоков → счётчик `unextracted`
в coverage-отчёте. Отчёт сканирования ВСЕГДА показывает: checked-rules/test-files/
extracted-blocks/unextracted-files. Без этого слой молча не покрывает кастомные раннеры —
предсказанный провал.

### Test-file detection

Globs: `*.test.*`, `*.spec.*`, `test_*.py`, `*_test.py`, `tests/`, `__tests__/`,
conftest.py — централизованная таблица, не хардкод в правилах.

## 2. Правила первой волны (10, по precision/AI-specificity)

| # | id | precision | механика |
|---|---|---|---|
| 1 | test/tautology | ~100% | expect(true).toBe(true), assert True, expect(x).toBe(x), assert x == x — тот же литерал/идентификатор с обеих сторон |
| 2 | test/no-assertion | высокий | тело блока без assert/expect/raises; whitelist: smoke-маркер в имени, test-helpers |
| 3 | test/sole-weak-assertion | высокий | единственный ассерт: toBeDefined/toBeTruthy/is not None/len(x)>0/assertNotNull |
| 4 | test/bare-expect | ~95% | expect(x) без вызова матчера; mock.assert_called без скобок (не вызван) |
| 5 | test/mocked-subject | ~95% | vi.mock/jest.mock/mock.patch модуля, совпадающего с subject тест-файла (эвристика по имени) — ФЛАГМАН AI-паттерна |
| 6 | test/swallowed-assertion | ~90% | ассерты только внутри catch/except; except: pass в тесте |
| 7 | test/unawaited-assertion | высокий | .resolves/.rejects без await/return; expect внутри setTimeout |
| 8 | test/focused-test | ~100% | .only/fit/fdescribe — мультиязычно (jest-плагин закрывает только JS) |
| 9 | test/snapshot-only | ~95% severity-warn | все ассерты — snapshot-матчеры |
| 10 | test/fixed-sleep | высокий | sleep(N)/setTimeout с литеральной длительностью в теле теста |

## 3. Обязательные adversarial FP-fixtures (D2, >=5 negative на правило)

Из разведки — конкретные легитимные паттерны, которые НЕ должны флагаться:
- expect.assertions(n) + ассерт в try (jest-async pattern)
- literal-array for..of с ассертами в цикле (parametrized-by-hand)
- stored promise: `const p = foo(); await p` — не unawaited
- pytest.raises как context manager — это ассерт
- numpy/hypothesis @given — генеративные тесты, assert внутри decorators-композиции
- benchmark/perf тесты без ассертов (имя содержит bench/perf — whitelist)
- `assert cond, "msg"` python — валидный ассерт, не bare
- snapshot + хотя бы один не-snapshot ассерт — не snapshot-only
- helper-функции с ассертами, вызванные из теста (customAssert) — документированный
  FP-класс для no-assertion: допустимый residual, severity warning смягчает

## 4. D2-контракт на волну

Каждое правило: >=3 positive fixtures, >=5 negative (>=2 adversarial из списка выше),
bench cohort delta 0, severity warning, experimental: true. Промоушн — по одному,
отдельными PR, с evidence.

## 5. Явно НЕ в первой волне

- conditional-assertion (средний precision)
- test-mirrors-implementation (слабо механизируемо)
- negative-path coverage (suite-level)
- Java (tsDetect territory)
- mutation-testing-позиционирование: мы — дешёвая детерминированная аппроксимация
  сигнала на write-time, не конкурент mutation testing

## 6. Порядок implementation внутри волны

1. extraction + test-file detection + unextracted-coverage (отдельный коммит)
2. test/tautology + test/focused-test (нулевой FP, validation pipeline end-to-end)
3. test/no-assertion + test/bare-expect
4. test/mocked-subject + test/snapshot-only
5. test/sole-weak-assertion + test/swallowed-assertion + test/unawaited-assertion + test/fixed-sleep
6. Rust parity-решение ОТЛОЖЕНО до промоушна (D3); но hook-path для test-файлов
   должен fail-soft делегировать JS при active experimental test rules — см. PLAN P3.4
