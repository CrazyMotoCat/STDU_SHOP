# STDU SHOP · M2-PRODUCT-01 / E2E-02 · Цена по запросу

**27.12.2026 · PASS для безопасного публичного fallback в UTC; отдельное расхождение во внутреннем supplier freshness при не-UTC.** Проверка выполнена на одноразовых синтетических данных. Это не приёмка production и не разрешение на разработку M3.

## Проверенный кандидат

- База main: `a43e16a70c8602e9a650bf5e89a19046f0b97384`.
- [#70](https://github.com/CrazyMotoCat/STDU_SHOP/pull/70): `ff7fc4afdb9459d489cbef13752ad1ac53cef391`.
- [#71](https://github.com/CrazyMotoCat/STDU_SHOP/pull/71): `c4b49cfd4698244728a03d4bec5d8597b3ab4133`.
- [#72](https://github.com/CrazyMotoCat/STDU_SHOP/pull/72): `0dd9f2a1a92c388f97c4acd249f91aff054ee414`.
- Точное локальное объединённое дерево: `c4d807bf04cc0682619f1c043c0a9b20a8fe6ac9`. #73 не включён. Frozen install Node 24.19.0 / pnpm 11.25.0 / Next.js 16.5.3, R1-004 OpenAPI 1.1.0, R1-007 1.0.0, 19 исторических locks — PASS; существующие unit tests freshness — 3/3 PASS.

## Что реально доказано

На PostgreSQL 18.6, Redis 8.0.2 (CI использует 7.4.2), настоящем NestJS и Chromium 158, с часовым поясом сессии БД UTC, проведён один сквозной тест (**1/1 PASS, 40,95 с; 16 других тестов не запускались**). Применены существующие миграции к одноразовой БД и использована штатная ограниченная роль приложения.

1. Через реальные staff endpoints созданы и опубликованы синтетический товар и фильтруемая характеристика; создано предложение поставщика с приватной численной закупочной стоимостью, источником и сроком, точное сопоставление отдельно одобрено уполномоченным тестовым сотрудником.
2. Зафиксирован не подменённый тестом момент истечения: наблюдение источника `2026-12-25T08:36:34.768Z`, явное `expiresAt=2026-12-27T08:36:49.768Z`, соответствующий сохранённый epoch `1798360609768`; после реального истечения DB epoch `1798360610062`. В служебном API freshness сменился **CURRENT → STALE**, отбор CURRENT исключил это предложение, отбор STALE включил; одобренное сопоставление идентичности осталось CURRENT. Закупочная сумма и provenance остались в единственной неизменённой редакции, публичная редакция товара не изменилась.
3. До и после истечения анонимные `/products` (список, старые технические filter-ссылки и детальная карточка), `/brands` и `/categories/{slug}/filters` вернули HTTP 200 и неизменившиеся безопасные данные. Цена в карточке и строках списка — ровно `{kind: "ON_REQUEST", label: "Цена по запросу"}`. Приватные ключи, численное значение, сведения поставщика, источник и внутренние маркеры не обнаружены. Без сессии служебный read — 401, без необходимого разрешения — 403, несуществующий публичный supplier route — 404.
4. Реальные страницы Next.js → NestJS → PostgreSQL после истечения проверены в Chromium без перехвата запросов: плитка, список, таблица и детальная карточка при 360 и 1280 px, везде видима «Цена по запросу», старой суммы, supplier/provenance в DOM и HTML нет. Сделано 8 снимков; Next запущен в dev-режиме в изолированном стенде с реальным HTTPS proxy. Это не новый production build.

## Важное ограничение frozen V1

[CAT-06](https://github.com/CrazyMotoCat/STDU_SHOP/blob/ff7fc4afdb9459d489cbef13752ad1ac53cef391/docs/spec/03_MASTER_TZ_R1.md#L31) и [E2E-02](https://github.com/CrazyMotoCat/STDU_SHOP/blob/ff7fc4afdb9459d489cbef13752ad1ac53cef391/docs/spec/08_TESTS_AND_ACCEPTANCE.md#L20) требуют не показывать устаревшие цены. Но [OD-004A-08](https://github.com/CrazyMotoCat/STDU_SHOP/blob/ff7fc4afdb9459d489cbef13752ad1ac53cef391/docs/plans/R1-004A-contract-decisions.md#L67-L71) фиксирует только ON_REQUEST в публичном DTO; [R1-007](https://github.com/CrazyMotoCat/STDU_SHOP/blob/ff7fc4afdb9459d489cbef13752ad1ac53cef391/docs/contracts/R1-007-supplier-domain-contract.md#L24-L34) сохраняет предложения staff-only и неизменные публичные price fields. [Состояние freshness](https://github.com/CrazyMotoCat/STDU_SHOP/blob/ff7fc4afdb9459d489cbef13752ad1ac53cef391/docs/contracts/R1-007-supplier-state-machine.md#L11-L21) не публикует цену. [PublicCard](https://github.com/CrazyMotoCat/STDU_SHOP/blob/ff7fc4afdb9459d489cbef13752ad1ac53cef391/apps/api/src/catalog/catalog.product.service.ts#L3353-L3366) возвращает ON_REQUEST без вычисления стоимости.

**Доказан реальный переход внутреннего предложения CURRENT → STALE и безопасный public fallback. Переход публичной подтверждённой численной цены → «Цена по запросу» НЕ поддерживается данным frozen контрактом и не проверялся.** Одобрение идентичности предложения не равнозначно одобрению цены продажи. Не добавлялись публичные суммы, parser/offers функции, API, БД, RBAC или изменения контракта.

## Отдельное внутреннее замечание (не-UTC, без публичной утечки)

В отдельной disposable диагностике на той же версии с зоной сессии PostgreSQL `Europe/Berlin` (**1/1 PASS проверки воспроизведения несовместимости, 8,23 с**) наблюдалось следующее:

- Намеренный UTC срок `2026-12-27T08:38:35.717Z` (epoch `1798360715717`), физически сохранённый epoch `1798357115717` — на 3 600 000 мс раньше.
- В одном 152-мс интервале DB epoch `1798360701131..1798360701283`: detail одного и того же одобренного синтетического предложения и строка unfiltered list обозначены CURRENT, но SQL-отбор по freshness=CURRENT его не включает, freshness=STALE включает. Обычная публичная выдача на том же стенде осталась ON_REQUEST и не раскрывала приватные значения. Часы не подменялись.
- Исходные точки для будущей отдельной проверки: [нормализация входных дат](https://github.com/CrazyMotoCat/STDU_SHOP/blob/ff7fc4afdb9459d489cbef13752ad1ac53cef391/apps/api/src/suppliers/suppliers.service.ts#L559-L562), [JS freshness](https://github.com/CrazyMotoCat/STDU_SHOP/blob/ff7fc4afdb9459d489cbef13752ad1ac53cef391/apps/api/src/suppliers/offer-freshness.ts#L8-L22), [проекция detail](https://github.com/CrazyMotoCat/STDU_SHOP/blob/ff7fc4afdb9459d489cbef13752ad1ac53cef391/apps/api/src/suppliers/suppliers.service.ts#L469-L480), [SQL freshness list](https://github.com/CrazyMotoCat/STDU_SHOP/blob/ff7fc4afdb9459d489cbef13752ad1ac53cef391/apps/api/src/suppliers/suppliers.service.ts#L1196-L1206). Первоначальный raw `clock_timestamp()` в Prisma при этой конфигурации тоже отображался на +1 ч к реальному UTC epoch. Это наблюдение о несовпадении трактовки времени и двух путей чтения, не установленная причина в конкретном драйвере.

[R1-007 frozen data model](https://github.com/CrazyMotoCat/STDU_SHOP/blob/ff7fc4afdb9459d489cbef13752ad1ac53cef391/docs/contracts/R1-007-supplier-data-model.md#L7) требует UTC. В UTC конфигурации срок, detail и list согласованы в целевом тесте. Перед отдельной работой M3 следует подтвердить UTC-сессию целевого стенда и отдельно исследовать timezone handling. Это не обнаруженный дефект публичной цены; production и его timezone не проверялись. Supplier module не изменён.

## Артефакты и границы

- `price-proof.json` SHA256 `c0da8a7b7d08e23333004fbcfe235561cecda6709ab0801e205b96ed20616493`.
- `timezone-diagnostic.json` SHA256 `372f85571105494d59281f9ca1430b394ad1da89f9398db920200dfe32365b80`.
- Точный local-only тест `m2-price-acceptance.local.test.ts` SHA256 `bb47ffb21147d8403111472d802107086d3c046beabe5dcf1b7f6f645cc25576`; диагностический `m2-price-timezone-diagnostic.local.test.ts` SHA256 `84b9fcb37a3f58d5dfcf2cc4a809db15f1ec6d25ce34e5035065e564199cb47e`. Оба адаптированы из существующего R1-007 runtime test и сохранены отдельно, не коммитились. Снимки 8 PNG и их SHA сохранены с доказательствами.
- Docker не применялся, все свои PG/Redis/Nest/Next/Chromium процессы закрыты, тестовые данные синтетические и изолированные; реальных цен/документов нет, parser не запущен. Исходники/дорожная карта не менялись; GitHub/main/production не затронуты. Полный CI не заменяется этим срезом.
