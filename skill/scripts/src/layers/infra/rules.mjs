// Rule ids are stable across promotion (D3 invariant): experimental→promoted changes metadata only.
export const INFRA_RULES = [
  {
    id: "infra/compose-obsolete-version",
    layer: "infra",
    severity: "warning",
    experimental: true,
    message: "compose-файл несёт устаревший верхнеуровневый ключ `version:` (obsolete со времён Compose Specification, Docker Compose v2 игнорирует его с предупреждением)",
    why: "Ключ `version` требовался docker-compose v1 (EOL июнь 2023); спецификация Compose объявила его obsolete, а v2 печатает warning и игнорирует значение — исключение: `docker stack deploy` (swarm) до сих пор читает файл по v3-схеме, там ключ не meaningless. Это распространённый legacy hygiene-долг, который LLM постоянно воспроизводят из обучающих данных; встречается он и в человеческих репозиториях, поэтому правило — hygiene-сигнал, а не чистая LLM-сигнатура.",
    instead: "удалить строку `version:` целиком, если файл не обслуживает swarm/v1-окружение — имя проекта при необходимости задаётся верхнеуровневым `name:`",
    write: "services: как первый верхнеуровневый ключ, без version",
    ignoreWhen: "файл осознанно обслуживает docker-compose v1, swarm/stack deploy или совместимость с ними — с комментарием-обоснованием у ключа, называющим сам класс ограничения (v1 / swarm / stack / compatibility-pinning); topical noise («version pinning», «compose file»), неконкретные «legacy»/«needed» и посторонние шапки файла не считаются",
    doNot: "Не меняйте значение version на «более свежее» — для compose v2 любое значение obsolete; не добавляйте фиктивный комментарий ради обхода.",
    ifBlocked: "Если деплой действительно pinned на compose v1 или swarm stack deploy, зафиксируйте это в комментарии-обосновании у ключа или согласуйте подавление с пользователем.",
  },
]

export const INFRA_RULES_EN = {
  "infra/compose-obsolete-version": {
    message: "compose file carries the obsolete top-level `version:` key (obsolete since the Compose Specification; Docker Compose v2 ignores it with a warning)",
    why: "The `version` key was required by docker-compose v1 (EOL June 2023); the Compose Specification declared it obsolete and v2 prints a warning while ignoring the value — exception: `docker stack deploy` (swarm) still parses the file under the legacy v3 schema, where the key is not meaningless. This is common legacy hygiene debt that LLMs reproduce constantly from training data; it also occurs in human-written repositories, so the rule is a hygiene signal, not a pure LLM signature.",
    instead: "delete the `version:` line entirely unless the file serves a swarm/v1 environment — the project name, when needed, is set by the top-level `name:` key",
    write: "services: as the first top-level key, no version",
    ignoreWhen: "the file deliberately serves docker-compose v1, swarm/stack deploy, or compatibility with them — and carries a justification comment at the key naming the constraint class itself (v1 / swarm / stack / compatibility pinning); topical noise («version pinning», «compose file»), generic «legacy»/«needed», and unrelated file headers do not count",
    doNot: "Do not bump the version value to a «newer» one — for compose v2 every value is obsolete; do not add a dummy comment to evade the rule.",
    ifBlocked: "If deployment is genuinely pinned to compose v1 or swarm stack deploy, record that in a justification comment at the key or agree on suppression with the user.",
  },
}
