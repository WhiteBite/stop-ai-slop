#!/usr/bin/env node
import { fileURLToPath } from "node:url"
import { checkProseText } from "../src/layers/prose/checks.mjs"
import { fingerprint } from "../src/baseline.mjs"
import { runGenerator } from "../lib/run-generator.mjs"

const target = fileURLToPath(new URL("../../../tests/oracle/v2-prose.tsv", import.meta.url))
const hex = (s) => Buffer.from(s, "utf8").toString("hex") || "-"
const samples = [
  "This parser was refactored to replace the legacy lexer.",
  "Previously used instead of the old lexer.",
  "No longer relies on the old parser.",
  "It is worth noting that this is reliable.",
  "It's not just fast — it's reliable.",
  "Not only does it parse safely, it also validates.",
  "Studies have shown that it works.",
  "Only time will tell.",
  "Стоит отметить, что данный модуль работает стабильно.",
  "Это не просто сервер — это инфраструктура.",
  "Ранее использовалось вместо старого кода.",
  "[describe changes]", "TODO: fill PR", "This PR makes various improvements.",
  "All tests pass.", "All tests pass. Run `npm test`.", "Tests pass locally.",
  "Обновлены файлы по запросу. Все тесты проходят.",
  "Различные исправления и улучшения. Проверка проходит.",
  "Внесены различные улучшения в конфигурацию. Проверка завершилась успешно.",
  '`It is worth noting that` remains a quoted example.',
  '"It is worth noting that" is a quotation.',
  "«Стоит отметить, что данный» — пример.",
  "https://example.org/was-refactored-to-replace",
  "<!-- It is worth noting that -->",
  "---\ntitle: It is worth noting that\n---\nclean",
  "```md\nIt is worth noting that\n```\nclean",
  "~~~\nIt is worth noting that\n```\nIt is worth noting that\n~~~",
  "- **Fast**: seamless experience\n- **Safe**: robust execution\n- **Clear**: plain result\n- **Easy**: simple use",
  "- **Fast**: seamless `code`\n- **Safe**: robust execution\n- **Clear**: plain result\n- **Easy**: simple use",
  "<!-- slop-allow: prose/ai-rhetoric -->\nIt is worth noting that\nIt is worth noting that",
  "<!-- stop-ai-slop-ignore-file prose/ai-rhetoric -->\nIt is worth noting that",
  "<!-- stop-ai-slop-ignore-line --> It is worth noting that",
  "Nothing to report.", "", "😀 It is worth noting that text",
  "I hope this helps with the setup.",
  "Certainly! Here is the configuration.",
  "Great question! The parser handles it.",
  "Would you like me to add tests?",
  "As an AI language model, I cannot guarantee it.",
  "Let me know if you need more detail.",
  "Sure, here is the snippet.",
  "If you have any questions, ask below.",
  "Надеюсь, это поможет разобраться.",
  "Отличный вопрос. Разберём ниже.",
  "Как языковая модель, я не уверен.",
  "Хотите, я добавлю пример?",
  "Если у вас есть вопросы, напишите.",
  "Вот вариант конфигурации.",
  "Вот варианты настройки конфигурации:",
  "`I hope this helps` is a quoted example.",
  "«Отличный вопрос» — пример цитаты.",
  "See [docs](https://example.org/page?utm_source=chatgpt.com) here.",
  "See https://example.org/page?utm_source=newsletter here.",
  "utm_source=chatgpt.com outside any url.",
  "Text with 【oaicite:0】 inline citation.",
  "Source copied †source from the web.",
  "ChatGPT said: use this snippet.",
  "  > Gemini said: try again.",
  "copilot said: check the docs.",
  "![diagram](https://example.org/d.png)",
  "[reference](https://example.org/page)",
  "Certainly, this approach is deterministic.",
  "I hope this documentation is clear.",
  "Мы адресуем проблему производительности в этом модуле.",
  "На ежедневной основе система проверяет обновления.",
  "Решение базировано на микросервисной архитектуре.",
  "Модуль базируется на проверенных алгоритмах.",
  "В современном мире технологии развиваются быстро.",
  "Важно понимать, как работает кэш.",
  "Исследования показывают, что этот подход эффективен.",
  "Таким образом, можно сделать вывод о стабильности.",
  "Это про компромисс между латентностью и надёжностью.",
  "Система является надёжной. Модуль позволяет гибко настраивать очередь и обеспечивает повторную доставку. Контур осуществляется автоматически. Компонент является избыточным, но позволяет масштабировать нагрузку и обеспечивает резерв. Узел является активным и позволяет обслуживать запросы.",
  "Модуль является частью ядра. Он проверяет подписи, шифрует трафик и пишет журнал. Конфигурация читается из файла, ошибки приводят к остановке. Пользователь задаёт параметры через CLI.",
  "Обеспечение повышения эффективности проведения мониторинга является приоритетом команды.",
  "Управление конфигурацией системы выполняется через файл настроек.",
  "Описание реализации функции приведено ниже. Парсер читает файл построчно и строит дерево разбора.",
  "Данный модуль проверяет вход. Данный подход устойчив к сбоям. Данная проверка выполняется быстро. Данное условие обязательно для всех профилей. Данный механизм включён по умолчанию. Остальные параметры настраиваются отдельно и влияют только на производительность контура.",
  "Заданный параметр определяет поведение. Заданный интервал контролирует частоту. Заданный лимит защищает очередь. Заданный таймаут прерывает запрос. Пользователь задаёт значения в конфигурации, а модуль валидирует их при запуске без лишних проверок.",
  "This feels like the wrong abstraction.",
  "The real question is whether rollback is safe.",
  "The parser is genuinely deterministic.",
  "The actual implementation remains synchronous.",
  "The first migration is destructive. That said, rollback is tested.",
  "This is one of those tradeoffs that depends on workload.",
  "It is not merely a cache, but a coordination layer.",
  "Release validation is explicit. Moreover, the loader validates schema versions before rollout. Furthermore, the coordinator compares desired state with active deployment. Additionally, the reporter preserves evidence for review. Operators verify the error rate, rollback owner, and exact command output before approval.",
  "In today's platform landscape, the control plane is not just a convenience, but a foundation. In today's operational reality, the workflow is not just automation, but a catalyst. In today's engineering environment, the interface is not just a dashboard, but a lever. The implementation remains ordinary and direct.",
]
const paths = ["README.md", "docs/GUIDE.ru.md", "CHANGELOG.md", "ChangeLog-notes.txt", "doc.rst", "<pr-body>"]
const rows = ["# path(hex)\ttext(hex)\tpr-body\tcommit-message\tprotect(hex)\tline~rule~severity~reason(hex)~fingerprint"]
for (const path of paths) for (const text of samples) for (const mode of [0, 1, 2]) for (const protect of ["", "worth noting"]) {
  const options = { prBody: mode === 1, commitMsg: mode === 2, protectTerms: protect ? [protect] : [] }
  const findings = checkProseText(path, text, options)
  const result = findings.map((f) => [f.lineNo, f.rule, f.severity, hex(f.reason ?? ""), fingerprint(f)].join("~")).join(";") || "-"
  rows.push([hex(path), hex(text), Number(options.prBody), Number(options.commitMsg), hex(protect), result].join("\t"))
}
const content = rows.join("\n") + "\n"
runGenerator({ name: "gen-prose-fixtures", target, content })
