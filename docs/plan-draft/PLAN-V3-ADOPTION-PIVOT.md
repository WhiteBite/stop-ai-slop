# PLAN v3 — ADOPTION PIVOT amendment (2026-12-21)

Статус: binding amendment к PLAN-EXPANSION v2-ULTIMATE. Принят после конвергентного
вердикта трёх независимых hostile critics (E: plan-vs-reality, F: process, G: adoption).
Конвергенция трёх разных углов атаки — самый сильный сигнал за программу.

## 1. Вердикты критиков — конвергентные находки

1. **Conviction-порядок v2 был инвертирован реальностью.** W1-distribution оказался
   не «ops filler», а единственным bottleneck'ом; detector-волны после него съели
   ~55% коммитов при ~8% на distribution (CRITIC-F, reflog analysis).
2. **Cold-start проблема отсутствовала в плане полностью.** Working install ≠
   recommended. Агенты рекомендуют из training data и публичного контента — корпус,
   учащий агентов, тот же что убеждает людей. Shortcut-канала не существует.
3. **Validate-or-cut — dead letter.** Kill-date не был назначен ни разу — процесс
   на бумаге. Это damning-доказательство неисполняемости governance.
4. **F1 filler — качественно сделанный шум.** Собственные census'ы волн отвечают
   «careless slop не найден в wild», wild recall не измерен. При 0 пользователях
   это inventory для клиента, которого нет.
5. **Review treadmill.** «Until reviewers stop finding problems» — perpetual motion:
   ревьюер обязан находить. go-log-continue: 6 коммитов на одно advisory-правило;
   destructive-ddl: corpus hit rate 6.9% не сдвинулся ни на пункт после всех раундов.
6. **W2 REBUILD был предотвращён design-attack'ом.** Финальный ответ читался из
   security-модели GitHub Actions за 20 минут без строчки кода.
7. **COMPETITIVE.md — лучший артефакт репо — закопан.** 181/181 vs 8 файлов у
   лучшего конкурента, verified — и упоминание на строке ~700 README.

## 2. Binding decisions

### 2.1 Detector-волны ЗАМОРОЖЕНЫ до adoption signal
W3 (evidence infra), W4 (test-slop flagship), W5 (recon-gated), F1.10, F2 signatures —
заморожены. Разморозка ТОЛЬКО по одному из триггеров:
- verifiable non-maintainer install/issue/PR от внешнего пользователя, или
- adoption-волны сами доказывают потребность (demo требует покрытия).

Исключение: CI parity long-tail и release stabilization — это credibility
precondition для adoption, НЕ detector-волна; они в N1.

### 2.2 Новый порядок волн
- **N0 — Adoption proof** (текущая волна): README surgery, scan-отчёты по известным
  репо, публикация benchmark, marketing drafts, SKILL.md EN-first, registry completions.
- **N1 — Release stabilization tail**: gen-oracle diff-mode ports, platform parity.
  Credibility precondition, pre-existing debt.
- **N2 — Community distribution**: awesome-list PRs (после 1-2 недель npm uptime),
  OpenSSF badge, integration issues в receptive проекты.
- **N3 — Measurement**: success gate определён в §3; observability минимальный
  (stars/issues от non-maintainers — без телеметрии, продукт не следит за пользователями).

### 2.3 Процессные поправки — binding для всех будущих волн
1. **Attack-design перед implement** для всего security/boundary-adjacent:
   one-page threat model → один critic-pass по ДОКУМЕНТУ → implement → verify.
   Вердикт REBUILD на уровне кода после пропущенного design-attack = process failure.
2. **Review budget по tier.** Experimental/advisory: 1 hostile round + 1 bounded round,
   потом ship-or-cut. Stable/boundary: 2 раунда + verify. Раунд N+1 требует
   named harmed party — «could be more honest» не harmed party, а docs commit.
3. **Outcome metric pre-registered per wave** в commit message волны. Если пост-фактум
   дельта метрики нулевая (precedent: destructive-ddl 6.9% flat) — волна закрывается
   converged-by-rule, не по reviewer discretion.
4. **Distribution timebox**: до первого non-maintainer пользователя ≥30% коммитов
   на adoption-visible работу. Conviction-ordering декларацией доказанно не работает —
   enforcement механический.
5. **Validate-or-cut исполняется или удаляется.** Arch layer получает kill-date:
   если к v4-freeze нет evidence внешнего использования --arch в non-advisory mode —
   layer вырезается или весь механизм validate-or-cut признаётся decorative и
   удаляется из процесса честно.
6. **Release path exercise**: version bump имеет 10+ поверхностей (whack-a-mole
   прецедент v3.0.1) — нужен bump-скрипт; monthly dry-run release pipeline.

### 2.4 Мета kill-switch
Если после публикации benchmark+posts и scan-отчётов нет ни одного verifiable
non-maintainer сигнала (star от незнакомца, issue, FP report, install trace) в течение
8 недель — это PMF-ответ. Все detector-волны остаются замороженными, и проект
переходит в maintenance honesty mode: поддержка, no expansion, честный статус
в README. Узнать это за 8 недель дешевле, чем после ещё одной expansion-волны.

## 3. N0 success gate
Волна N0 успешна когда: benchmark опубликован (post минимум на одной площадке),
scan-отчёты в репо, README проходит 5-minute test (problem→demo→install→evidence
за первый экран), SKILL.md EN-first, MCP registry live. Это не adoption-метрика —
это readiness-метрика. Adoption-метрика = §2.4.

## 4. Что критики НЕ оспорили
Идентичность §0 v2 (deterministic verification layer), фильтры admission,
CUT-решения (deprecated-API, merge-queue enforcement, UI-slop), NO-GO dependency
control. Они остаются binding. Критики атаковали allocation и process, не identity.
