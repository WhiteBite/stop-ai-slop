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
  {
    id: "infra/gha-template-injection",
    layer: "infra",
    severity: "warning",
    experimental: true,
    message: "небезопасные входные данные GitHub Actions (заголовок/тело issue, PR, комментария, head_ref и т.п.) интерполированы `${{ }}` прямо в `run:`/`script:` блок — классическая template injection",
    why: "Выражения `${{ }}` раскрываются ДО передачи строки в shell или интерпретатор JS: quoting внутри run не защищает, потому что подстановка уже произошла. Заголовки и тела issue/PR/comment/review, имена веток (head_ref) и сообщения коммитов контролируются автором PR — ветка вида `zzz\";echo${IFS}\"hello\";#` валидна по правилам GitHub. Это canonical-класс уязвимостей CI с 2020 года, активно эксплуатируемый в дикой природе (кампания hackerbot-claw 2026: awesome-go, trivy, DataDog, akri). Правило общебезопасностное, а не LLM-сигнатура: форму пишут и люди, но агенты генерируют CI без security-сканирования и воспроизводят уязвимые формы из обучающих данных. zizmor/actionlint покрывают ту же семантику в CI; дифференциация здесь — перехват в момент генерации файла и zero-install сканирование для репозиториев без security CI вообще.",
    instead: "передать значение через переменную окружения и использовать shell-подстановку внутри run: `env: TITLE: ${{ github.event.issue.title }}` + `\"$TITLE\"` — env-pass-through разрывает инъекцию, потому что значение никогда не становится частью синтаксиса shell/JS",
    write: "run: |\n  echo \"$TITLE\"\n  env или поле env: шага с выражением",
    ignoreWhen: "почти никогда: безопасные листья (.sha/.number/.id/.author_association) детектор не флагает; серые случаи (интерполяция в неисполняемый контекст — heredoc в файл, сравнение строк) освобождаются suppression-директивой с обязательным не-weak обоснованием, которое фиксирует security-анализ в диффе",
    doNot: "Не пытайтесь экранировать значение внутри `${{ }}` — подстановка происходит до парсинга shell, экранирование бессмысленно; не выносите значение в промежуточную shell-переменную через ту же интерполяцию.",
    ifBlocked: "Если контекст заведомо не исполняемый (например значение пишется в файл данными, а не кодом), зафиксируйте анализ в обосновании suppression-директивы и согласуйте с пользователем.",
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
  "infra/gha-template-injection": {
    message: "untrusted GitHub Actions input (issue/PR title or body, comment body, head_ref, etc.) is interpolated `${{ }}` directly inside a `run:`/`script:` block — the classic template injection",
    why: "`${{ }}` expressions are expanded BEFORE the string reaches the shell or the JS interpreter: quoting inside run does not protect because the substitution already happened. Titles and bodies of issues/PRs/comments/reviews, branch names (head_ref) and commit messages are controlled by the PR author — a branch like `zzz\";echo${IFS}\"hello\";#` is valid under GitHub rules. This is the canonical CI vulnerability class since 2020, actively exploited in the wild (the 2026 hackerbot-claw campaign: awesome-go, trivy, DataDog, akri). The rule is a general-security rule, not an LLM signature: humans write the shape too, but agents generate CI without security scanning and reproduce vulnerable shapes from training data. zizmor/actionlint cover the same semantics in CI; the differentiation here is interception at file-generation time and zero-install scanning for repos with no security CI at all.",
    instead: "pass the value through an environment variable and use shell expansion inside run: `env: TITLE: ${{ github.event.issue.title }}` + `\"$TITLE\"` — env pass-through breaks the injection because the value never becomes part of shell/JS syntax",
    write: "run: |\n  echo \"$TITLE\"\n  with the expression in the step's env: field",
    ignoreWhen: "almost never: safe leaves (.sha/.number/.id/.author_association) are not flagged; gray cases (interpolation into a non-executable context — a heredoc written as data, string comparison) are exempted through a suppression directive with a mandatory non-weak reason that records the security analysis in the diff",
    doNot: "Do not try to escape the value inside `${{ }}` — substitution happens before shell parsing, so escaping is meaningless; do not route the value through an intermediate shell variable via the same interpolation.",
    ifBlocked: "If the context is provably non-executable (e.g. the value is written to a file as data, not code), record that analysis in the suppression directive's reason and agree on it with the user.",
  },
}
