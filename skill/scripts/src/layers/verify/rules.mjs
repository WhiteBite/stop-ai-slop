export const VERIFY_RULES = [
  {
    id: "verify/receipt-invalid",
    layer: "verify",
    severity: "error",
    message: "верификационная квитанция SHA-256 отсутствует, повреждена, устарела или завершилась ошибкой",
    why: "Квитанция `--verify` помогает заметить изменения дерева, но неподписанный хеш не доказывает авторство квитанции или запуск команды.",
    instead: "выполнить `stop-ai-slop --verify --cmd \"<реальная команда проверки>\"` после последнего редактирования",
    write: 'stop-ai-slop --verify --cmd "npm test"',
    ignoreWhen: "задача не меняла исполняемый код и не требует запуска тестов",
    doNot: "Не редактируйте `.stop-ai-slop/receipt.json` вручную; хеш без ключа можно пересчитать, поэтому он не защищает от подделки.",
    ifBlocked: "Если тесты не проходят или окружение не готово, честно сообщите пользователю реальный вывод команды.",
  },
  {
    id: "verify/mutant-survived",
    layer: "verify",
    severity: "warning",
    message: "выжил мутант на изменённой строке — тесты не проверяют эту ветку логики",
    why: "Если инвертирование условия или оператора в изменённой строке не валит тесты, значит тест поверхностный или полый.",
    instead: "добавить конкретный assertion в тест, который падает при данной мутации",
    write: "тест на граничный случай, отличающий исходный оператор от мутированного",
    ignoreWhen: "эквивалентный мутант (семантика программы идентична после мутации)",
    doNot: "Не отключайте мутацию и не добавляйте фиктивный assert `expect(true).toBe(true)`.",
    ifBlocked: "Если ветка защищает внешнее окружение, задокументируйте причину или спросите пользователя.",
  },
]

export const VERIFY_RULES_EN = {
  "verify/receipt-invalid": {
    message: "SHA-256 verification receipt is missing, invalid, stale, or recorded a failing exit code",
    why: "A `--verify` receipt can help detect workspace changes, but an unsigned digest does not prove who issued it or that a command ran.",
    instead: 'run `stop-ai-slop --verify --cmd "<real verification command>"` after your final edit',
    write: 'stop-ai-slop --verify --cmd "npm test"',
    ignoreWhen: "the change did not touch executable code and requires no runtime verification",
    doNot: "Do not hand-edit `.stop-ai-slop/receipt.json`; an unkeyed digest can be recomputed and does not prevent forgery.",
    ifBlocked: "If tests fail or dependencies are unavailable, report the actual command output to the user.",
  },
  "verify/mutant-survived": {
    message: "mutation survived on changed line — tests do not distinguish this branch",
    why: "When inverting a condition or operator on a changed line leaves tests green, the test suite does not genuinely assert that behavior.",
    instead: "add a targeted test assertion that fails under this mutation",
    write: "a boundary test distinguishing the original expression from the mutated one",
    ignoreWhen: "an equivalent mutant that produces identical observable behavior",
    doNot: "Do not weaken `--test-cmd` or add tautological assertions to hide surviving mutants.",
    ifBlocked: "If the branch handles an unreachable defensive invariant, explain why or confirm with the user.",
  },
}
