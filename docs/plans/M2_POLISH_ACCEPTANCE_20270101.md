# M2 · Полировка по двум независимым аудитам, 01.01.2027

Требования: R1-003…006 и R1-018, CAT-01…08; [M2_ROADMAP](M2_ROADMAP.md), [M2_ACCEPTANCE](M2_ACCEPTANCE.md), [AGENTS](../../AGENTS.md). Режим **AUTO_MERGE**, без изменения FROZEN/решений 1–108/production. Один согласованный M2-кандидат: общие UI, каталоговый импорт и реальная приёмка должны проверяться вместе после M1 #142; независимые срезы остаются отдельными коммитами и свидетельствами.

## Исходные данные и проверенный объём

Оба аудита фиксировали main `10925a8b5903e4c306c25270fad80d9c3f383702` после #140. Исторический exact post-main FAIL 17/19 не переносится на новый срез: #141 main `bdeaa1ae7d3d0749106fd4323da76c92e44339a3` прошёл [FULL 19/19](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/53114676821). Компонентные исходные доказательства собраны на синтетических стендах до интеграции с M1 #142. Текущая база интеграции `18f0cfc219dc4c0ad0985f630d00efc53cdb47eb` после [#142](https://github.com/CrazyMotoCat/STDU_SHOP/pull/142). Точный M1 PR candidate [FULL](https://github.com/CrazyMotoCat/STDU_SHOP/actions/runs/53120672725) 19/19; его post-main и новый M2 CI — отдельные проверки.

| Срез | Проверенная исходная ревизия | Фактическое локальное свидетельство (не hosted M2 merge) |
| --- | --- | --- |
| M2 visitor baseline | `bdeaa1ae7d3d0749106fd4323da76c92e44339a3` | 18/18 A/B/C одним real browser run, 6/6 независимых lab, actual PASSPORT 475 B signed ClamAV epoch, cleanup; exact scale real PG/Nest/Next 125 published /25 brands, 360/1280, 1 case pass; 18 иных случаев deliberately filtered. |
| Пагинация каталога | `d027c1f8b1a66b8c9d89ce0db1478cda657b3e04` | Реальный RED на исходном продукте, 6 ожидаемых viewport assertions; GREEN на Chromium 360/1280 и 125/25: допустимое pageSize17 сохраняется, out-of-range positive total восстанавливается на последней странице с повторяющимися фильтрами, true empty не меняется. 23/23 targeted, typecheck/ESLint/Prettier, FROZEN, cleanup; independent GO. |
| R1-006 import | `87ea6d56025a4e785cd28c88f4383058107b6136` | 21+7 actual browser/API/DB tests в UTC и независимо 21+7 Europe/Berlin, 56/56 total без skip, cleanup дважды. FROZEN 56/56; 18 targeted Vitest, 20 targeted Python; full Python 388 pass/4 pre-existing skip на неизменном ingestion subtree. Независимые security/release GO. Single-session cursor, 101+ own runs, atomic failed refresh, late refs/mapping/upload guards, explicit source-only sheet omission, source lineage immutable, actual TAB U+0009 через внутренний non-whitespace token, correct public HTTP200 DRAFT-negative/positive control. |
| R1-018/CAT-03 | `e22547b56e52f21f5854d6ffd82bf6f528b7cd63` | Exact verified receipt: actual HTTP11/11, browser1/1, CAT03 current closed2/2 (пять явно named admitted сценариев НЕ запускались/НЕ засчитаны), AUTHORITY NONE, cleanup/ports confirmed, 35/35 CI policy, strict receipt negatives, content/check/compat. Добавлен отдельный обязательный job в существующий FULL, без ослабления других ворот. Native source bootstrap владение и SHA-pins reviewed; hosted ещё должен реально пройти. |
| R1-004 manual relations | `4449f0bfc333b111711da584b9dd83195aa21c77` | 15 targeted units, независимый source/security review; actual named browser+Nest/PG/Redis 1/1, 19 штатных тестов в этом профиле намеренно filtered; stale target HTTP409/no DB or audit mutation, explicit refresh/reselect, persisted immutable draft and one success audit, separate reviewer publish, editor review403, reader UI/API deny, public HTTP target stale hidden after republish. Exact owned process cleanup, no API/DB/RBAC/FROZEN changes. Штатный 19-case profile и mock browser отдельно проверяются; не выдавать fixture или filter за runtime PASS. |

Доказательства источника и итоговый exact hosted job/receipt проверяются раздельно. Новый source не получает коммерческого допуска из успешного CI. Любые изменения базовой ветки требуют повторной актуальной проверки.

## Приёмка 38 критериев и остаточные условия

Исходный знаменатель сохраняется: **32 VERIFIED + 1 ACCEPTED design-only + 5 REVIEW_REQUIRED = 38**. Это прежние scoped статусы, пока новый интегрированный кандидат не доказан; технические дефекты из двух аудитов не скрываются под историческим VERIFIED. Новые проверки уточняют 05.02/05.03, 07.01…03, 08.01…02, 09.04, 06.01/10.03, 11.01/11.03, 13.01…03 и общую CI трассировку. Отдельно проверены синтетические границы ролей, а не все возможные реальные пользователи.

Внешние критерии **05.02** представительный реальный ассортимент, **10.01** реальные фото и права/качество, **10.03** дополнительные типы документов и разрешения, **11.02** реальные достоверные реквизиты/материалы и публичный R1-018 cutover, **13.04** бизнес-приёмка остаются REVIEW_REQUIRED. Дизайн #82 не переутверждается. Нет права на произвольные медиа/документы, публичную числовую цену, production RFQ/PII, реальные поставщики, внешний scanner или cutover. E2E M3/M4/M5 вне данного изменения.

## Интеграционное ворото

- Сохранить #142 staff/session navigation, HTTPS build profile и R1-002B immutable receipt; не перезаписывать его CI или права.
- Перепроверить exact composite source, реальные browser/runtime проверки и independent reviews, затем обычный PR с обязательным FAST/FULL и точным gate (включая m2-content-isolated).
- Штатный merge только после всех обязательных проверок текущего HEAD и merge candidate; после — exact post-main FULL. До этого статус **PENDING INTEGRATION**, не MERGED/ACCEPTED.
- Действия production и реальные материалы не входят в техническую полировку.
