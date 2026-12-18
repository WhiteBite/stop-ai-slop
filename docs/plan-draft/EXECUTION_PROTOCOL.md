# Execution protocol для dev-волн (оркестраторский контракт)

## Цикл одной волны
1. **Dev-волна**: 1-3 параллельных subagent_general с disjoint scope (никогда два агента
   не пишут один файл). Каждому — полный контекст: файлы, конвенции, таблица RULES,
   generator parity требования, co-ship ограничения.
2. **Gate перед коммитом** (обязательно, сам оркестратор или агент):
   - `node skill/scripts/scan.mjs --staged` — clean
   - `node skill/scripts/scan.mjs --self-test` — все PASS
   - генераторные проверки in sync (65 checks)
   - cargo test если тронут Rust; typecheck если тронут TS
3. **Коммит** одной волной, imperative subject <=100 chars, без emoji/footers.
4. **Review-волна**: 2-3 subagent_explore ревьюера с разными линзами:
   - correctness/parity (JS vs Rust vs Kotlin расхождения, fixture drift)
   - precision/FP-анализ (новые правила против реальных паттернов, edge cases)
   - adversarial (обходы, injection surface, regression риски)
5. **Фикс-цикл**: находки ревьюеров → фикс-агент → повторные ревьюеры.
   Цикл повторяется пока ревьюеры не перестают находить проблемы (max 3 итерации,
   потом эскалация к пользователю).
6. Только потом — следующая волна.

## Дисциплина
- package-lock.json никогда не коммитим.
- Ничего не пушим без явного запроса.
- Каждая волна обновляет docs/TECH_DEBT.md если оставляет долг.
- Каждое новое правило: fixture в --self-test + bench cohort прогон если трогает precision.
- Co-ship gate: detector-semantics и baseline-semantics не в одном диффе.
- Если волна требует нарушения — явный --allow-coship с причиной, зафиксированной в коммите.
