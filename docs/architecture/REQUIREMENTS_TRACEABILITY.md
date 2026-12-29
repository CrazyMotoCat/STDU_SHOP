# Прослеживаемость R1

Срез исходников `dd1e3b0a8eb653590bfc27e06482238e8d7302f8`, 29.12.2026. [FULL CI исходной ревизии](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/52467444478). Нормативные формулировки остаются в [реестре решений](../spec/01_DECISION_REGISTER.md), [ТЗ](../spec/03_MASTER_TZ_R1.md), [backlog](../spec/09_ROADMAP_BACKLOG.md) и [сценариях приёмки](../spec/08_TESTS_AND_ACCEPTANCE.md). Для всех строк применимы [границы R1](../spec/02_RELEASE_SCOPE.md) и [архитектурные границы](../spec/04_ARCHITECTURE.md).

`VERIFIED` означает доказанный объём проверки, указанный в строке. `IMPLEMENTED` означает наличие реализации. `PARTIALLY_IMPLEMENTED` охватывает ограниченный срез. `ACTIVE` включает ещё не реализованное требование либо утверждённое ограничение. `DEFERRED` относится к будущим релизам. `SUPERSEDED` сопровождается ссылкой на более позднее правило. `REVIEW_REQUIRED` указывает на открытое решение или отсутствующее доказательство приёмки. Техническая проверка синтетического контура не даёт бизнес-приёмки.

## Backlog, контракты и доказательства

Ссылки на тесты обозначают способ проверки. Статус полного E2E указывается отдельно. Операционные границы и данные M0/M1 приведены в [отчёте](../plans/M0_M1_FINAL_ACCEPTANCE_REPORT.md).

| ID     | ТЗ, решения                              | Контракт и архитектура                                                                                                                                                            | Реализация → тест → доказательство                                                                                                                                                              | Статус                |
| ------ | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| R1-001 | OPS, №46–49                              | [Foundation](../contracts/R1-001-foundation.md), [инструменты](../adr/ADR-002-tooling.md)                                                                                         | [Compose](../../infra/compose/compose.yaml) → [smoke](../../scripts/smoke.mjs) → [R1-001](../plans/R1-001-verification.md)                                                                      | VERIFIED              |
| R1-002 | ADM-01, ADM-03, №16/49/50/55/85          | [ADR-003](../adr/ADR-003-staff-auth.md), [ADR-004](../adr/ADR-004-file-storage.md), [OpenAPI](../contracts/R1-002-staff.openapi.json), [RBAC](../contracts/R1-002-rbac-matrix.md) | [Identity](../../apps/api/src/identity) → [runtime](../../apps/api/test/r1-002b.runtime.test.ts) → FULL, R1-002B                                                                                | VERIFIED              |
| R1-003 | CAT-01, №28–31                           | Дизайн Graphite & Petrol                                                                                                                                                          | [Web](../../apps/web/src/app) → [UI smoke](../../scripts/ui-smoke.mjs) → [M2](../plans/M2_ACCEPTANCE.md)                                                                                        | VERIFIED              |
| R1-004 | CAT-02/03/05, №24/26                     | [Catalog OpenAPI](../contracts/R1-004-catalog.openapi.json), [CAT-03 gate](../contracts/proposals/M2-CAT-DOCUMENTS-v2-freeze.md)                                                  | [API](../../apps/api/src/catalog) → [runtime](../../apps/api/test/r1-004b.catalog.runtime.test.ts) → [M2](../plans/M2_ACCEPTANCE.md), с ограничениями документов                                | PARTIALLY_IMPLEMENTED |
| R1-005 | CAT-03/04/06, №2/24/32/33/58             | [Catalog OpenAPI](../contracts/R1-004-catalog.openapi.json)                                                                                                                       | [SSR-каталог](../../apps/web/src/app/catalog) → [browser smoke](../../scripts/catalog-ui-smoke.mjs) → [M2](../plans/M2_ACCEPTANCE.md), синтетический ассортимент                                | PARTIALLY_IMPLEMENTED |
| R1-006 | CAT-05, №6/25                            | [Catalog import](../contracts/R1-006-catalog-import-contract.md)                                                                                                                  | [Runtime import](../../apps/api/test/r1-006b.import.runtime.test.ts) → FULL R1-006B, [M2](../plans/M2_ACCEPTANCE.md)                                                                            | PARTIALLY_IMPLEMENTED |
| R1-007 | SRC-05/06, №22/57                        | [Supplier OpenAPI](../contracts/R1-007-suppliers.openapi.json)                                                                                                                    | [Supplier runtime](../../apps/api/test/r1-007b.supplier.runtime.test.ts) → [M3](../plans/M3_ACCEPTANCE.md)                                                                                      | VERIFIED              |
| R1-008 | SRC-01/02/03/08, №45/49/58               | [Ingestion](../contracts/R1-008B-ingestion-contract.md)                                                                                                                           | [FastAPI](../../services/ingestion/src/ingestion) → [TEST runtime](../../apps/api/test/r1-008b.ingestion.runtime.test.ts) → [M3](../plans/M3_ACCEPTANCE.md), допуски внешних источников открыты | PARTIALLY_IMPLEMENTED |
| R1-009 | SRC-04/05/07, CAT-06, №56–60             | [Review/apply](../contracts/R1-009A-review-apply.md)                                                                                                                              | [Supplier ingestion](../../apps/api/src/supplier-ingestion) → [Review runtime](../../apps/api/test/r1-009a.review.runtime.test.ts) → [M3](../plans/M3_ACCEPTANCE.md)                            | PARTIALLY_IMPLEMENTED |
| R1-010 | REQ-01…04, №7/19/35/55                   | [Inquiry API](../contracts/R1-010-inquiries.openapi.json), [ADR-005](../adr/ADR-005-malware-scanning.md)                                                                          | [Inquiries](../../apps/api/src/inquiries) → [runtime](../../apps/api/test/r1-010b.inquiry.runtime.test.ts) → [M4.6](../plans/M4_6_ACCEPTANCE.md)                                                | PARTIALLY_IMPLEMENTED |
| R1-011 | SPEC-01/02, №27/62                       | [Isolated processing](../contracts/R1-011-processing-isolated-v1.md)                                                                                                              | [Ingestion](../../services/ingestion/src/ingestion) → [pytest](../../services/ingestion/tests/test_specification_extraction.py) → [M4.6 CSV](../plans/M4_6_ACCEPTANCE.md)                       | PARTIALLY_IMPLEMENTED |
| R1-012 | SPEC-03/04, №27/61/62                    | [Isolated specification API](../contracts/R1-011-013-specifications-isolated-v1.2.openapi.json)                                                                                   | [Specifications](../../apps/api/src/specifications) → [Exact match fixture](../../services/ingestion/tests/test_specification_match_fixture.py) → [M4.6](../plans/M4_6_ACCEPTANCE.md)           | PARTIALLY_IMPLEMENTED |
| R1-013 | SPEC-05/06, №36/37/61/97                 | [Isolated engineering](../contracts/R1-013-engineering-isolated-v1.md)                                                                                                            | [Specifications](../../apps/api/src/specifications) → [Owned E2E](../../scripts/m46-owned-run.py) → [M4.6 CSV](../plans/M4_6_ACCEPTANCE.md)                                                     | PARTIALLY_IMPLEMENTED |
| R1-014 | CALC-01…05, №21/34/38/39/59/85/86        | [Принятый бизнес-профиль](../contracts/proposals/R1-014B-adopted-business-profile.md)                                                                                             | [M5](../plans/M5_ROADMAP.md), живой runtime и E2E-10 открыты                                                                                                                                    | REVIEW_REQUIRED       |
| R1-015 | QUOTE-01/02/03/05, №8–10/63/65/85        | [Эскиз API](../spec/06_API_CONTRACTS.md)                                                                                                                                          | [M5](../plans/M5_ROADMAP.md), E2E-11…14 ожидают реализацию                                                                                                                                      | ACTIVE                |
| R1-016 | QUOTE-04/05/06, №64–66                   | [Граница токена КП](../adr/ADR-003-staff-auth.md)                                                                                                                                 | [M5](../plans/M5_ROADMAP.md), E2E-15…17 ожидают реализацию                                                                                                                                      | ACTIVE                |
| R1-017 | REQ-03, ADM-02, №19/20/45                | [Архитектура](../spec/04_ARCHITECTURE.md)                                                                                                                                         | [M5](../plans/M5_ROADMAP.md), E2E-18 ожидает реализацию                                                                                                                                         | ACTIVE                |
| R1-018 | CAT-07/08, ADM-04, №11–13/29/34/35/53/54 | [Content API](../contracts/R1-018-content.openapi.json)                                                                                                                           | [Content](../../apps/api/src/content) → [runtime](../../apps/api/test/content-runtime.test.ts) → [M2](../plans/M2_ACCEPTANCE.md)                                                                | PARTIALLY_IMPLEMENTED |
| R1-019 | OPS, №48/49, E2E-01…20                   | [Operations](../spec/07_SECURITY_OPERATIONS.md)                                                                                                                                   | [FULL](../../.github/workflows/ci-full.yml) → [парное восстановление](../operations/R1_LOCAL_OPERATIONS.md) и изолированные срезы → R1 E2E целиком открыт                                       | PARTIALLY_IMPLEMENTED |
| R1-020 | OPS, №48/49                              | [Критерии приёмки](../spec/08_TESTS_AND_ACCEPTANCE.md)                                                                                                                            | [Runbook](../operations/R1_LOCAL_OPERATIONS.md) → [RC-10](../plans/R1_COMPLETION_ROADMAP.md), release gate открыт                                                                               | PARTIALLY_IMPLEMENTED |

## E2E и обязательные сквозные требования

Номера решений в сценариях определены в нормативной [матрице E2E](../spec/08_TESTS_AND_ACCEPTANCE.md). Строки ниже показывают покрытие срезом backlog, включая остаток перед сквозной приёмкой.

| Сценарий | Backlog                | Доказанная область либо пропуск                                                    | Статус                |
| -------- | ---------------------- | ---------------------------------------------------------------------------------- | --------------------- |
| E2E-01   | R1-005, R1-010         | Публичный каталог и изолированный RFQ проверялись отдельно                         | PARTIALLY_IMPLEMENTED |
| E2E-02   | R1-005, R1-009         | Профильное доказательство fallback в M2/M3, контур реальной закупочной цены открыт | PARTIALLY_IMPLEMENTED |
| E2E-03   | R1-006                 | R1-006B и браузерные проверки предпросмотра, общая M2 приёмка открыта              | PARTIALLY_IMPLEMENTED |
| E2E-04   | R1-008, R1-009         | R1-008B/R1-009A для изолированных TEST-источников                                  | PARTIALLY_IMPLEMENTED |
| E2E-05   | R1-007, R1-009         | Действующие проверки строгой идентичности и поштучной связи                        | PARTIALLY_IMPLEMENTED |
| E2E-06   | R1-002, R1-008         | TEST запуск проверяет RBAC, механизм расписания отсутствует                        | PARTIALLY_IMPLEMENTED |
| E2E-07   | R1-011, R1-012         | Unit XLSX, реальная приёмка XLSX и секций открыта                                  | PARTIALLY_IMPLEMENTED |
| E2E-08   | R1-012, R1-013         | Изолированная спецификация сохраняет неопределённые строки                         | PARTIALLY_IMPLEMENTED |
| E2E-09   | R1-013                 | Изолированная история CSV и техническая редакция                                   | PARTIALLY_IMPLEMENTED |
| E2E-10   | R1-014                 | Профиль M5 и ожидаемая живая калькуляция                                           | REVIEW_REQUIRED       |
| E2E-11   | R1-015                 | Открыт                                                                             | ACTIVE                |
| E2E-12   | R1-002, R1-014, R1-015 | Реестр продавцов есть, снимок утверждённого КП открыт                              | PARTIALLY_IMPLEMENTED |
| E2E-13   | R1-015, R1-016         | Открыт                                                                             | ACTIVE                |
| E2E-14   | R1-007, R1-015         | История цен есть, неизменяемое КП открыто                                          | PARTIALLY_IMPLEMENTED |
| E2E-15   | R1-016                 | Открыт                                                                             | ACTIVE                |
| E2E-16   | R1-016                 | Открыт                                                                             | ACTIVE                |
| E2E-17   | R1-002, R1-010, R1-016 | Staff и файлы проверяются отдельно, портал открыт                                  | PARTIALLY_IMPLEMENTED |
| E2E-18   | R1-017                 | Открыт                                                                             | ACTIVE                |
| E2E-19   | R1-011                 | Unit форматов и изолированные доказательства CSV, эксплуатационный профиль открыт  | PARTIALLY_IMPLEMENTED |
| E2E-20   | R1-008                 | Внешние источники и их контур допуска открыты                                      | REVIEW_REQUIRED       |

| Сквозное требование ТЗ                               | Реализация, проверка и остаток                                         | Статус                |
| ---------------------------------------------------- | ---------------------------------------------------------------------- | --------------------- |
| Русский язык и адаптивность                          | R1-003/005, [M2](../plans/M2_ACCEPTANCE.md)                            | PARTIALLY_IMPLEMENTED |
| Серверные права, приватные файлы и служебные поля    | R1-002/004/010/016, [модель защиты](../spec/07_SECURITY_OPERATIONS.md) | PARTIALLY_IMPLEMENTED |
| Интерес к КП без обязательств                        | R1-016, E2E-15                                                         | ACTIVE                |
| Воспроизводимость и неизменяемая история утверждений | R1-013/015, E2E-09/14                                                  | PARTIALLY_IMPLEMENTED |
| Обработка ошибок разбора без потери исходной заявки  | R1-010…013, E2E-08/19                                                  | PARTIALLY_IMPLEMENTED |

## Требования ТЗ

Колонка backlog связывает формулировку ТЗ с контрактом, реализацией и доказательством в таблице выше.

| ID       | Backlog                        | Подтверждённая область и остаток                             | Статус                |
| -------- | ------------------------------ | ------------------------------------------------------------ | --------------------- |
| CAT-01   | R1-003, R1-018                 | Главная и навигация, UI smoke                                | VERIFIED              |
| CAT-02   | R1-004                         | Бренды, категории, настраиваемые характеристики              | VERIFIED              |
| CAT-03   | R1-004, R1-005                 | Публичная карточка, остаток CAT-03 документов                | PARTIALLY_IMPLEMENTED |
| CAT-04   | R1-005                         | Фильтры, поиск, представления и сравнение, M2                | PARTIALLY_IMPLEMENTED |
| CAT-05   | R1-004, R1-006                 | Редактор и staging импорта, M2                               | PARTIALLY_IMPLEMENTED |
| CAT-06   | R1-005, R1-009                 | Fallback и профиль свежести, M2/M3                           | PARTIALLY_IMPLEMENTED |
| CAT-07   | R1-010, R1-018                 | Страницы щитов, сквозной технический запрос открыт           | PARTIALLY_IMPLEMENTED |
| CAT-08   | R1-018                         | Фиксированные шаблоны, часть SEO проверена                   | PARTIALLY_IMPLEMENTED |
| SRC-01   | R1-008                         | Реальный допуск источников открыт                            | PARTIALLY_IMPLEMENTED |
| SRC-02   | R1-008                         | Ручной TEST запуск                                           | VERIFIED              |
| SRC-03   | R1-008                         | Staging TEST                                                 | VERIFIED              |
| SRC-04   | R1-009                         | По одному в TEST, остаток B04                                | PARTIALLY_IMPLEMENTED |
| SRC-05   | R1-007, R1-009                 | Точный SKU и ручная связь                                    | VERIFIED              |
| SRC-06   | R1-007, R1-009                 | История предложений и сроки, M3                              | PARTIALLY_IMPLEMENTED |
| SRC-07   | R1-009, R1-014                 | Черновики, поиск в заявке открыт                             | PARTIALLY_IMPLEMENTED |
| SRC-08   | R1-008                         | Проверенное восстановление TEST worker                       | VERIFIED              |
| REQ-01   | R1-010                         | Синтетический CSV RFQ, правовой допуск открыт                | PARTIALLY_IMPLEMENTED |
| REQ-02   | R1-010                         | Статусы, назначения в staff API                              | IMPLEMENTED           |
| REQ-03   | R1-010, R1-017                 | Комментарии есть, уведомления открыты                        | PARTIALLY_IMPLEMENTED |
| REQ-04   | R1-010, R1-011                 | CSV оригинал и восстановление подтверждены                   | PARTIALLY_IMPLEMENTED |
| SPEC-01  | R1-011                         | Разбор форматов, полный real path только CSV                 | PARTIALLY_IMPLEMENTED |
| SPEC-02  | R1-011                         | Provenance CSV, XLSX/PDF сквозной проход открыт              | PARTIALLY_IMPLEMENTED |
| SPEC-03  | R1-012                         | Предложения дублей в изолированном контуре                   | PARTIALLY_IMPLEMENTED |
| SPEC-04  | R1-012, R1-013                 | Точная идентичность и ручные решения в изолированном контуре | PARTIALLY_IMPLEMENTED |
| SPEC-05  | R1-013                         | Техническая редакция в изолированном CSV-контуре             | PARTIALLY_IMPLEMENTED |
| SPEC-06  | R1-013                         | История изолированного CSV                                   | PARTIALLY_IMPLEMENTED |
| CALC-01  | R1-014                         | Живой ручной выбор закупочной основы открыт                  | REVIEW_REQUIRED       |
| CALC-02  | R1-014                         | Прикладная калькуляция ожидает M5                            | ACTIVE                |
| CALC-03  | R1-014                         | Утверждённый профиль, рабочий контракт M5 открыт             | REVIEW_REQUIRED       |
| CALC-04  | R1-014                         | Ручная логистика и налоговый пересчёт открыты                | ACTIVE                |
| CALC-05  | R1-014, R1-015                 | Снимок в утверждённом КП открыт                              | ACTIVE                |
| QUOTE-01 | R1-015                         | Черновик и решение менеджера открыты                         | ACTIVE                |
| QUOTE-02 | R1-015                         | Секции и клиентская проекция открыты                         | ACTIVE                |
| QUOTE-03 | R1-002, R1-015                 | Реестр реализован, снимок продавца открыт                    | PARTIALLY_IMPLEMENTED |
| QUOTE-04 | R1-016                         | PDF и обратная связь открыты                                 | ACTIVE                |
| QUOTE-05 | R1-015, R1-016                 | История и истечение КП открыты                               | ACTIVE                |
| QUOTE-06 | R1-016                         | Capability клиента и DTO открыты                             | ACTIVE                |
| ADM-01   | R1-002                         | Staff auth, разрешения и аудит; R1-002B                      | VERIFIED              |
| ADM-02   | R1-010, R1-017                 | Этапы заявки, доставка и SLA открыты                         | PARTIALLY_IMPLEMENTED |
| ADM-03   | R1-002, R1-004, R1-010, R1-016 | Изоляция нескольких срезов, единая библиотека и КП открыты   | PARTIALLY_IMPLEMENTED |
| ADM-04   | R1-018                         | Фиксированные шаблоны и профильные проверки SEO              | PARTIALLY_IMPLEMENTED |

## Все 108 решений

Номер отсылает к оригинальной формулировке в [историческом реестре](../spec/01_DECISION_REGISTER.md). Ссылки backlog задают цепочку реализации и тестов. Для отложенных решений «Позднее» означает границу R1, даже когда в R1 есть смежная основа. Источник границы для каждой такой строки — [объём релиза](../spec/02_RELEASE_SCOPE.md).

| №   | Связь                  | Проверка актуальности и реализации                                             | Статус                |
| --- | ---------------------- | ------------------------------------------------------------------------------ | --------------------- |
| 1   | R1-005, R1-010, R1-016 | Каталог и изолированный гостевой RFQ есть, полный путь до КП открыт            | PARTIALLY_IMPLEMENTED |
| 2   | R1-005, R1-009         | Публичная политика цены и fallback, полноценная цепочка свежести открыта       | PARTIALLY_IMPLEMENTED |
| 3   | R1-003, R1-018         | Целевая аудитория страниц отражена в структуре                                 | IMPLEMENTED           |
| 4   | R1-018                 | Направления сайта есть; региональные условия проверяются по контенту владельца | REVIEW_REQUIRED       |
| 5   | Позднее                | Склад и подзаказ → №23/70–73                                                   | DEFERRED              |
| 6   | R1-006                 | CSV/XLSX staging и решение редактора, supplier API отложены                    | PARTIALLY_IMPLEMENTED |
| 7   | R1-010                 | Гостевой RFQ подтверждён в M4 CSV; кабинет отложен по №17–18                   | PARTIALLY_IMPLEMENTED |
| 8   | R1-015                 | Черновик и решение менеджера открыты                                           | ACTIVE                |
| 9   | R1-015, R1-016         | Режимы представления и клиентский DTO открыты                                  | ACTIVE                |
| 10  | R1-002, R1-014, R1-015 | Реестр есть, рабочие налоги и снимок КП открыты                                | PARTIALLY_IMPLEMENTED |
| 11  | R1-018                 | Страницы инженерных направлений, связанный коммерческий путь открыт            | PARTIALLY_IMPLEMENTED |
| 12  | R1-018                 | Категории шкафов на сайте отражены частично                                    | PARTIALLY_IMPLEMENTED |
| 13  | R1-010, R1-018         | Типовые страницы и изолированный RFQ, полный BOM открыт                        | PARTIALLY_IMPLEMENTED |
| 14  | R1-013, R1-018         | Изолированное версионирование есть; паспорт выпуска по №76 отложен             | PARTIALLY_IMPLEMENTED |
| 15  | Позднее                | Производственные стадии → №92–96                                               | DEFERRED              |
| 16  | R1-002                 | Матрица, административный аудит и серверные проверки R1-002B                   | VERIFIED              |
| 17  | Позднее                | Корпоративные кабинеты → №18                                                   | DEFERRED              |
| 18  | Позднее                | Корпоративный доступ отложен; анонимный RFQ по №7, R1-010                      | DEFERRED              |
| 19  | R1-010, R1-017         | Внутренние комментарии есть, внешние уведомления открыты                       | PARTIALLY_IMPLEMENTED |
| 20  | R1-017                 | SLA и каналы доставки открыты                                                  | PARTIALLY_IMPLEMENTED |
| 21  | R1-014, R1-015         | Принятый профиль; коммерческая настройка и согласования открыты                | REVIEW_REQUIRED       |
| 22  | R1-007                 | Версионированные предложения по SKU и профильный runtime                       | VERIFIED              |
| 23  | Позднее                | Количество и движения → №71–73                                                 | DEFERRED              |
| 24  | R1-004, R1-005         | Публичная и staff номенклатура, документы частично                             | PARTIALLY_IMPLEMENTED |
| 25  | R1-006, R1-008, R1-009 | Два staging-процесса; фактические допуски поставщиков открыты                  | PARTIALLY_IMPLEMENTED |
| 26  | R1-004                 | Управляемые бренды, категории и поля, R1-004B                                  | VERIFIED              |
| 27  | R1-011, R1-012, R1-013 | Профили форматов различаются; ограничение ручной замены №61                    | PARTIALLY_IMPLEMENTED |
| 28  | R1-003                 | Graphite & Petrol, UI smoke и приёмка M2                                       | VERIFIED              |
| 29  | R1-003, R1-018         | Три направления на главной, M2                                                 | VERIFIED              |
| 30  | R1-003                 | Навигация и действия, UI smoke                                                 | VERIFIED              |
| 31  | R1-003, R1-010         | Первый экран и переходы; реальная загрузка зависит от M4                       | PARTIALLY_IMPLEMENTED |
| 32  | R1-005                 | Режимы каталога проверены browser smoke                                        | VERIFIED              |
| 33  | R1-004, R1-005         | Карточка, свойства и публичные данные; документы ограничены                    | PARTIALLY_IMPLEMENTED |
| 34  | R1-013, R1-014, R1-018 | Шаблоны щитов есть, BOM и калькуляция открыты                                  | PARTIALLY_IMPLEMENTED |
| 35  | R1-010, R1-018         | Формы и RFQ; полная динамическая схема открыта                                 | PARTIALLY_IMPLEMENTED |
| 36  | R1-013                 | Техническая редакция проверена для CSV                                         | PARTIALLY_IMPLEMENTED |
| 37  | R1-013                 | Изолированная история и повторная проверка                                     | PARTIALLY_IMPLEMENTED |
| 38  | R1-014                 | Расчёт шкафов открыт                                                           | ACTIVE                |
| 39  | R1-014                 | Нормативы труда и контроль двойного счёта открыты                              | ACTIVE                |
| 40  | Позднее                | Фактические часы → №101–103                                                    | DEFERRED              |
| 41  | Позднее                | QC → №76/100/106/107                                                           | DEFERRED              |
| 42  | Позднее                | Паспорт и гарантия → №76/77/80                                                 | DEFERRED              |
| 43  | Позднее                | Отгрузки → №67/88–89                                                           | DEFERRED              |
| 44  | R1-015, R1-020         | В R1 только КП; оплата и внешние закрывающие документы по №87–89 вне R1        | PARTIALLY_IMPLEMENTED |
| 45  | R1-008, R1-017         | TEST парсер есть, каналы ожидают M5                                            | PARTIALLY_IMPLEMENTED |
| 46  | R1-001                 | Собственный монорепозиторий                                                    | IMPLEMENTED           |
| 47  | R1-001                 | Пять компонентов, locked toolchain и smoke                                     | VERIFIED              |
| 48  | R1-001, R1-019, R1-020 | Compose и репетиция восстановления; целевой VDS открыт                         | REVIEW_REQUIRED       |
| 49  | R1-002, R1-019         | Защита staff, изоляция файлов по профилям; readiness M6 открыта                | PARTIALLY_IMPLEMENTED |
| 50  | R1-002                 | Конфигурируемый RBAC и общие staff routes; профильные действия M2–M5 отдельно  | IMPLEMENTED           |
| 51  | Позднее                | Отдельный задачник исключён; этапы → №92–94                                    | DEFERRED              |
| 52  | Позднее                | Расширенная операционная аналитика вне R1                                      | DEFERRED              |
| 53  | R1-005, R1-018         | SEO базовых маршрутов, расширение остаётся отдельным                           | PARTIALLY_IMPLEMENTED |
| 54  | R1-018                 | Фиксированные шаблоны, профильные тесты Content                                | VERIFIED              |
| 55  | R1-002, R1-004, R1-010 | Ссылки, версии и приватные файлы; единая библиотека частична                   | PARTIALLY_IMPLEMENTED |
| 56  | R1-009                 | Поштучный review/apply в TEST, M3                                              | PARTIALLY_IMPLEMENTED |
| 57  | R1-007, R1-009         | Точный SKU, ручная связь и профильные проверки                                 | VERIFIED              |
| 58  | R1-005, R1-008, R1-009 | Ручной запуск и публичный fallback доказаны в отдельных срезах                 | PARTIALLY_IMPLEMENTED |
| 59  | R1-007, R1-014         | Предложения реализованы; склад вне R1; решение менеджера открыто               | PARTIALLY_IMPLEMENTED |
| 60  | R1-009, R1-014         | Ограниченный CREATE; поиск в контексте заявки открыт                           | PARTIALLY_IMPLEMENTED |
| 61  | R1-012, R1-013         | Ручной выбор, автоматические аналоги исключены спецификацией                   | ACTIVE                |
| 62  | R1-011, R1-012         | CSV контур доказан; XLSX/PDF и большие спецификации не приняты целиком         | PARTIALLY_IMPLEMENTED |
| 63  | R1-015                 | Секции, общие суммы и связанные КП открыты                                     | ACTIVE                |
| 64  | R1-016                 | PDF, портал и реакция открыты, см. №66 и границы R1                            | ACTIVE                |
| 65  | R1-015, R1-016         | Редакции, истечение и защита истории открыты                                   | ACTIVE                |
| 66  | Позднее                | Черновик заказа отложен; R1 оставляет интерес к КП по №64                      | DEFERRED              |
| 67  | Позднее                | Частичные отгрузки в клиентском заказе                                         | DEFERRED              |
| 68  | Позднее                | Изменение заказа; связано с №93/103                                            | DEFERRED              |
| 69  | Позднее                | Рекламации и возвраты после поставки                                           | DEFERRED              |
| 70  | Позднее                | Заказы поставщикам; предложения остаются в R1-007                              | DEFERRED              |
| 71  | Позднее                | Ручные складские резервы                                                       | DEFERRED              |
| 72  | Позднее                | Корректировки остатков                                                         | DEFERRED              |
| 73  | Позднее                | Серийный/партионный учёт                                                       | DEFERRED              |
| 74  | Позднее                | Комплекты для склада; плановая BOM входит в R1-014                             | DEFERRED              |
| 75  | Позднее                | Выдачи и возвраты производства                                                 | DEFERRED              |
| 76  | Позднее                | Выпуск готового изделия; уточнения №100/106                                    | DEFERRED              |
| 77  | Позднее                | QR на готовый паспорт                                                          | DEFERRED              |
| 78  | Позднее                | ZIP эксплуатационных документов                                                | DEFERRED              |
| 79  | Позднее                | Архив и пересмотр эксплуатационных документов                                  | DEFERRED              |
| 80  | Позднее                | Сервисные обращения после поставки                                             | DEFERRED              |
| 81  | Позднее                | Вложения ПЛК без контура Git                                                   | DEFERRED              |
| 82  | Позднее                | Договорные условия передачи исходников                                         | DEFERRED              |
| 83  | Позднее                | Удалённый доступ вынесен из платформы                                          | DEFERRED              |
| 84  | Позднее                | Адрес при заказе/паспорте; отдельного реестра нет                              | DEFERRED              |
| 85  | R1-002, R1-014, R1-015 | Реестр продавцов работает, налоговый снимок открыт                             | PARTIALLY_IMPLEMENTED |
| 86  | R1-014                 | Логистика и упаковка ожидают калькуляцию                                       | ACTIVE                |
| 87  | Позднее                | Ручная регистрация оплат                                                       | DEFERRED              |
| 88  | Позднее                | Внешние закрывающие документы                                                  | DEFERRED              |
| 89  | Позднее                | PDF/сканы; ЭДО вне платформы                                                   | DEFERRED              |
| 90  | Позднее                | Возвраты средств                                                               | DEFERRED              |
| 91  | Позднее                | Предупреждения о предоплате                                                    | DEFERRED              |
| 92  | Позднее                | Даты и этапы заказов                                                           | DEFERRED              |
| 93  | Позднее                | Просрочка без переноса согласованного срока; №68                               | DEFERRED              |
| 94  | Позднее                | Ручная очередь производства                                                    | DEFERRED              |
| 95  | Позднее                | Согласование срока вне планировщика                                            | DEFERRED              |
| 96  | Позднее                | Этапы заказа; техпроверка заявки остаётся R1-013                               | DEFERRED              |
| 97  | R1-013                 | Подтверждена изолированная ответственная техническая редакция                  | PARTIALLY_IMPLEMENTED |
| 98  | Позднее                | Производство получает утверждённую редакцию; №99                               | DEFERRED              |
| 99  | Позднее                | Новая редакция после начала сборки                                             | DEFERRED              |
| 100 | Позднее                | Блокирующие замечания QC; №76                                                  | DEFERRED              |
| 101 | Позднее                | Фактическая себестоимость изделия                                              | DEFERRED              |
| 102 | Позднее                | Предупреждение по фактической марже                                            | DEFERRED              |
| 103 | Позднее                | Допрасходы заказа; №68                                                         | DEFERRED              |
| 104 | Позднее                | Техкарты/MES вне объёма                                                        | DEFERRED              |
| 105 | Позднее                | Внутренняя маркировка вне платформы                                            | DEFERRED              |
| 106 | Позднее                | Внешние испытания, вложение к QC                                               | DEFERRED              |
| 107 | Позднее                | Фото в QC, без отдельного архива                                               | DEFERRED              |
| 108 | Позднее                | Приборы и поверка вне платформы                                                | DEFERRED              |
