// Rule ids are stable across promotion (D3 invariant): experimental→promoted changes metadata only.
export const TEST_RULES = [
  {
    id: "test/tautology",
    layer: "test",
    severity: "warning",
    experimental: true,
    message: "тест утверждает тавтологию: одинаковый литерал или идентификатор с обеих сторон сравнения",
    why: "expect(true).toBe(true) и assert x == x зелёны всегда — такой тест имитирует проверку, не проверяя ничего, и раздувает метрики покрытия.",
    instead: "утверждать реальное поведение: сравнить результат вызова тестируемого кода с ожидаемым значением",
    write: "const total = cart.total(); expect(total).toBe(42) или assert cart.total() == 42",
    ignoreWhen: "осознанный smoke/probe тест инфраструктуры, явно помеченный в имени или согласованный с пользователем",
    doNot: "Не заменяйте тавтологию на единственный слабый ассерт вида toBeDefined() — проверьте конкретное значение или поведение.",
    ifBlocked: "Если контракт тестируемого кода неясен, остановитесь и спросите пользователя, какое поведение должен фиксировать тест.",
  },
  {
    id: "test/focused-test",
    layer: "test",
    severity: "warning",
    experimental: true,
    message: "в тесте остался маркер фокусировки (.only / fit / fdescribe / ftest) — остальные тесты файла молча не запускаются",
    why: "Агенты используют .only при отладке и забывают убрать его: CI становится зелёным, выполнив один тест из всего набора.",
    instead: "убрать модификатор фокусировки и прогнать весь набор тестов файла",
    write: "it(...) / describe(...) без .only, fit и fdescribe",
    ignoreWhen: "намеренная временная изоляция в локальной ветке, явно согласованная с пользователем перед коммитом",
    doNot: "Не обходите правило через describe.only вложенного блока или динамический вызов — это тот же пропуск набора.",
    ifBlocked: "Если фокус нужен для воспроизведения флаки-теста, сообщите пользователю и не коммитьте маркер.",
  },
]

export const TEST_RULES_EN = {
  "test/tautology": {
    message: "test asserts a tautology: the same literal or identifier on both sides of the comparison",
    why: "expect(true).toBe(true) and assert x == x are always green — such a test fakes verification while checking nothing and inflates coverage metrics.",
    instead: "assert real behavior: compare the result of exercising the code under test against an expected value",
    write: "const total = cart.total(); expect(total).toBe(42) or assert cart.total() == 42",
    ignoreWhen: "a deliberate smoke/probe test of the harness itself, explicitly marked in the name or approved by the user",
    doNot: "Do not replace the tautology with a sole weak assertion like toBeDefined() — assert a concrete value or behavior.",
    ifBlocked: "If the contract of the code under test is unclear, stop and ask the user which behavior the test should pin.",
  },
  "test/focused-test": {
    message: "focus marker left in test (.only / fit / fdescribe / ftest) — the rest of the suite silently never runs",
    why: "Agents use .only while debugging and forget to remove it: CI goes green after running a single test out of the whole suite.",
    instead: "remove the focus modifier and run the entire test suite of the file",
    write: "it(...) / describe(...) without .only, fit or fdescribe",
    ignoreWhen: "deliberate temporary isolation on a local branch, explicitly approved by the user before committing",
    doNot: "Do not evade the rule via a nested describe.only or a dynamic callee — it is the same silent skip.",
    ifBlocked: "If focus is needed to reproduce a flaky test, tell the user and do not commit the marker.",
  },
}
