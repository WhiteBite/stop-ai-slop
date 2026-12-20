// Rule ids are stable across promotion (D3 invariant): experimental→promoted changes metadata only.
export const INFRA_RULES = [
  {
    id: "infra/compose-obsolete-version",
    layer: "infra",
    severity: "warning",
    experimental: true,
    message: "compose-файл несёт устаревший верхнеуровневый ключ `version:` (obsolete со времён Compose Specification, Docker Compose v2 игнорирует его с предупреждением)",
    why: "Ключ `version` требовался только docker-compose v1 (EOL июнь 2023); спецификация Compose объявила его obsolete, а v2 печатает warning и игнорирует значение. LLM воспроизводят его из обучающих данных постоянно — человек, пишущий compose-файл в 2024+, его не ставит.",
    instead: "удалить строку `version:` целиком — имя проекта при необходимости задаётся верхнеуровневым `name:`",
    write: "services: как первый верхнеуровневый ключ, без version",
    ignoreWhen: "файл осознанно обслуживает окружение docker-compose v1 с комментарием-обоснованием у ключа, называющим само ограничение (version/compose/swarm); неконкретные «legacy»/«needed» и посторонние шапки файла не считаются",
    doNot: "Не меняйте значение version на «более свежее» — любое значение obsolete; не добавляйте фиктивный комментарий ради обхода.",
    ifBlocked: "Если деплой действительно pinned на compose v1, зафиксируйте это в комментарии-обосновании у ключа или согласуйте подавление с пользователем.",
  },
]

export const INFRA_RULES_EN = {
  "infra/compose-obsolete-version": {
    message: "compose file carries the obsolete top-level `version:` key (obsolete since the Compose Specification; Docker Compose v2 ignores it with a warning)",
    why: "The `version` key was only required by docker-compose v1 (EOL June 2023); the Compose Specification declared it obsolete and v2 prints a warning while ignoring the value. LLMs reproduce it constantly from training data — a human writing a compose file in 2024+ does not.",
    instead: "delete the `version:` line entirely — the project name, when needed, is set by the top-level `name:` key",
    write: "services: as the first top-level key, no version",
    ignoreWhen: "the file deliberately serves a docker-compose v1 environment and carries a justification comment at the key naming the constraint itself (version/compose/swarm); generic «legacy»/«needed» and unrelated file headers do not count",
    doNot: "Do not bump the version value to a «newer» one — every value is obsolete; do not add a dummy comment to evade the rule.",
    ifBlocked: "If deployment is genuinely pinned to compose v1, record that in a justification comment at the key or agree on suppression with the user.",
  },
}
