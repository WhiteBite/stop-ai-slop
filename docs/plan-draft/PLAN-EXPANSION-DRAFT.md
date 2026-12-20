# PLAN-EXPANSION v2-ULTIMATE — converged после 4 hostile critic waves (2026-12-20)

v0 убит критиками: D1-контрабанда, идентичность не профинансирована, distribution
выброшен молча, merge-queue коллективный дифф мёртв, deprecated-API это перманентная
программа. v1 разрешил 10/15 пунктов genuinely. v2 закрывает остаток CRITIC-D
(6 пунктов) — вердикт конвергенции: executable.

## 0. Идентичность — РЕШЕНО, не декларировано

Продукт = **deterministic verification layer for agent-authored change**.
Не «LLM-slop detector плюс гигиена». Новый scope-фильтр, заменяющий D1 в
write-time контексте:

- **Write-time hook правила** работают только внутри агентских сессий — authorship
  контекст гарантирован архитектурно, поэтому LLM-signature чистота не требуется.
  Требуется: правило верифицирует agent-behavioral/integrity свойство, а не
  general hygiene. OPERATIONALIZED: admission под "agent-behavioral" требует
  positive evidence — corpus-measured agent-vs-human differential ИЛИ
  mechanical-integrity invariant (tampering, trust-boundary, generated-artifact
  overwrite). «Агенты делают X чаще» без измерения = decorative filter, не admission.
  Advisory noise бюджет действует всегда.
- **CI/diff-mode правила** — находки несут authorship-импликацию, D1 жив:
  careful-human-trigger = out.
- **General hygiene** (deprecated API, стилистика) — out в обоих контекстах.
  Territory eslint/pylint с type information; наша дифференциация там ноль.

AUTHORITY MECHANICS: план не может supersede'ить binding strategy декларацией —
«adoption optional» в STRATEGY.md была considered retreat position, не oversight.
Поэтому **первый execution-коммит программы = STRATEGY.md amendment** с evidence
attached (449 vs 47k downloads, marginalization analysis), по прецеденту freeze-lift
в PLAN.md v2. До этого коммита W1-distribution не стартует.

## 1. Волны — execution order (conviction-ordered)

Порядок по conviction, не по cheapness: bottleneck и identity-ядро первые.
Независимые треки (distribution-ops vs detector-semantics vs evidence-infra)
МОГУТ идти параллельно — strict serialization независимых микро-батчей это
calendar waste без integration benefit. F1/F2 — filler-работа для параллельных
слотов, не блокирующий путь.

### W0 — Self-repair микро-коммиты (независимые items, НЕ одна волна)
1. README:602 stale Cursor adapter — doc fix.
2. action.yml merge_group crash-fix: не падать, enforce-at-PR-time documented.
   Collective-diff enforcement НЕ строить — per-PR attribution невозможен
   by construction, advisory batch-check это игнорируемый noise. Docs несут
   squash-mode recommendation: merge queue в squash mode имеет batch=1
   attribution тривиально — невозможный enforcement становится тривиальным бесплатно.
3. Python import/distribution divergence fix (PIL/pillow, yaml/pyyaml, cv2,
   sklearn, bs4, dateutil): curated mapping; severity mismatch разрешить в WARN.
4. detbench circularity methodology repair: honest claim boundary документирована.
5. Trust-boundary PROMOTED сюда: PR-head config гейтит собственный PR — это
   security hole в СУЩЕСТВУЮЩЕМ гейте, класс self-repair, не expansion.
   Design + fix: scan с base-revision/pinned policy.

### W1 — Distribution track (bottleneck, killer finding критика B)
P2 items из PLAN.md v2 проверить статус и довести: skills.sh, Claude plugin
directory, MCP registry, llms.txt, npx smoke matrix. 100x adoption gap —
единственный пункт плана адресующий реальный bottleneck. Приоры агентов липкие —
сломанный install навсегда. PARALLELIZABLE с detector треками — ops, не semantics.
GATED на STRATEGY.md amendment (§0).

### W2 — CI verification hardening (identity core completion)
1. Integrity checks routing в diff mode или documented harness-only requirement.
2. SARIF/external-report ingestion как compositional surface — проверить gaps.
3. Trust redesign completion после W0.5 (если W0.5 ограничился design+minimal fix).

### W3 — Evidence infrastructure (honesty-by-construction)
1. P8.1 audit hit-count machinery — prerequisite любого decay monitoring.
2. Provenance corpus protocol НА БУМАГЕ до построения: commit-trailer mislabel
   rate measurement, inter-rater check, published raw data, pre-registered
   rule-freeze dates. Без external audit слово «neutral» ЗАПРЕЩЕНО в copy —
   называем project-operated benchmark.
3. detbench repair из W0.4 feeding here.

### W4 — P4 test-slop flagship execution (по SPEC-P4)
Tautology/bare-expect/mocked-subject — D1-clean mechanically-pointless patterns.
Literature-smells (assertion roulette, mystery guest) НЕ добавлять — категориальная
ошибка: test-smell literature это human-smell literature. Если corpus внутри P4
покажет agent-specific over-index на каком-то literature smell — отдельное
adjudication с paired measurement, не раньше.

### W5 — Generated-artifact-edit (recon-gated, после W3.2)
Recon dependency: provenance corpus из W3.2. Scope honest: direct-edit channel
only, partial harness coverage by construction, advisory+friction forever.
Diff-mode inversion не делать — lockfile-sized added-line scanning не окупается.
Если recon не покажет agent-over-index — не строить.

### F1 — P7 remainder дожим (filler track, parallel slots)
По adjacency: item 8 destructive-DDL (recon census в полёте — измеряет
agent-differential; admission решается ДАННЫМИ по operationalized фильтру) →
item 9 unresolved-import (adjudication: drift-layer build-correctness completion,
не identity claim — layer pre-exists; severity WARN; split semantics
broken-local/undeclared/unresolvable) → item 10 heavy-barrel-import.
**Item 10 conditional:** careful humans пишут barrel imports постоянно —
admission только если recon покажет measurable agent-differential, иначе CUT
как hygiene с existing tooling (import-cost, eslint-plugin-import).
**Item 11 UI batch: CUT** — saturated + subjective, FP burden не окупается.
Каждый item полным циклом implement→hostile review→rounds.

### F2 — Signature maintenance micro-batch
Unicode box-drawing banners (U+2500-257F extension ASCII banner family) +
capitalized "Failed to" в error-throwing контекстах. CENSUS RESOLUTION:
lightweight census (5-6 repos, reuse existing clones), честно labeled
anecdote-grade probe — НЕ полный chmod-standard multi-day census. Стоимость
соответствует evidence классу. Один коммит, decay half-life месяцы документирован.

## 2. Governance additions (правила, не волны)

1. **Parity promotion budget**: max N=3 experimental→stable promotions per release;
   каждая promotion = Rust+Kotlin implementation ИЛИ explicit permanent-js-only
   exemption. Новый exemption класс "surface-scoped" для hook/CI rules — inherently
   JS-only (hook payloads нет в Gradle/native), D3 расширен. EXISTING DEBT
   DISPOSITION: surface-scoped exemptions ВЫХОДЯТ из parity ledger навсегда
   by design, не несутся как deferred; к v4-freeze аудит всех experimental rules
   с written disposition per rule (promote / permanent-experimental / retire) —
   bubble не копится невидимо.
2. **Validate-or-cut pilot**: один crowded layer (кандидат: arch) получает
   kill-criterion с датой — «нет evidence X к v4-freeze → mode удаляется».
   Validate без kill-date = life support, запрещено.
3. **Selftest scaling**: перед W4 parallelization/sharding pass — linear growth
   убьёт pre-commit culture при 10+ минутах.
4. Rule-registration machinery: schema harnessRules hand-maintenance уже лагает —
   генерация из RULES table, не ручные паттерны.

## 3. Explicit rejects (финальные, с решениями)

| Что | Почему |
|---|---|
| Deprecated-API lexicon | CUT окончательно: fails оба identity-фильтра, per-entry decay subscription структурна, territory eslint/pylint. Verification-honest версия (knowledge-cutoff staleness) требует version-resolved types = та же territory. Честной версии не существует |
| merge_queue collective-diff enforcement | per-PR attribution impossible by construction; остаётся crash-fix + squash-mode docs |
| UI-slop anything | saturated + subjective |
| duplication detection | specialized tools dominate |
| literature test-smells expansion | human-smell literature, категориальная ошибка |
| API/member hallucination | typecheckers' job, static ceiling 48-77% |
| MCP expansion | maintenance-mode, hook surfaces cover clients |
| new harness adapters beyond big-4 | validation over expansion; Kiro по adoption trigger |
| LLM review-bot surface | commoditized, steerable |
| localization | competitor + incident-corpus evidence |
| Terraform/pkg security scanning | positioning + SARIF import path exists |
| barrel-import unconditional | hygiene с existing tooling, если нет measured agent-differential |

## 4. W8 dependency-introduction control — NO-GO записан сейчас

Не gate, а решение: **NO-GO по умолчанию**. Триггер пересмотра единственный:
committed consumer (enterprise inbound или аналог) требующий offline dependency
control где existing tools не покрывают. Capability ceiling доказан треком
(hollow-handler TP 0/4 после 3 раундов; security surface это externally-driven
treadmill хуже parity). P7.9 unresolved-import дожимается как honest
build-correctness в F1 — operationalization NO-GO ветки.

## 5. Процесс

recon-first → implement → hostile review → bounded rounds до converged-or-documented;
corpus numbers reproducible-recipe; closure-as-resource-decision; одна волна =
один commit point + reviewer cycle. Сериализация только внутри зависимых цепочек
(W5 после W3.2; F1 items по adjacency). Независимые треки параллелятся.
W0 микро-коммиты независимы по построению.

## 6. Convergence record

- v0: 6 recon waves → synthesis draft
- critics A/B/C: ~15 пунктов атаки (epistemics, strategy, feasibility)
- v1: 10/15 resolved genuinely
- CRITIC-D convergence review: 6 остаточных пунктов, все закрыты в v2 без новой разведки
- Verdict path: executable. Дальнейшая критика — внутри implementation waves
  (hostile review per wave), не на уровне плана.
