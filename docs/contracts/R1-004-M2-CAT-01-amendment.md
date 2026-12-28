# R1-004 · M2-CAT-01 additive amendment

**Статус: FROZEN. OpenAPI: 1.1.0; база: FROZEN R1-004 1.0.0.**

27.12.2026 17:09 (Asia/Vladivostok, UTC+10) владелец Robert Anderson явно выбрал «Согласовать и реализовать» для [проекта M2-CAT-01](https://github.com/CrazyMotoCat/STDU_SHOP/blob/5fccac92824b8d9ab4f17aaeed49652c5ba21a87/docs/plans/M2_CATALOG_FILTERS_PROPOSAL.md) (полный перечень брендов и технических фильтров по названию для точной категории, на опубликованных товарах, без счётчиков). Настоящее дополнение замораживает техническую форму согласованного решения. Исторический проект и OD-004A-01…11 сохранены; не изменяются модель БД, R1-002, 28 staff и три существующие public операции, RBAC, аудит, права публикации, DTO карточки, старые ссылки. Основание: CAT-02/CAT-04/CAT-06, OD-004A-06, M2-CAT-01.

## Два новых GET

- `/v1/public/catalog/brands`: `q`, `categorySlug`, `includeDescendants`, повторяемый `filter` с действующей валидацией и выборкой `/products`; без `brandSlug`, `page`, `sort`. Страницы по `slug ASC` (канонический ASCII-порядок C), `pageSize` 1..100, default 24; уникальные `{slug,name}` только текущих ACTIVE брендов с хотя бы одним совпадающим публичным товаром. NULL brand не создаёт строку. Имя актуальной ACTIVE reference соответствует OD-004A-09. Не вычислять total.
- `/v1/public/catalog/categories/{slug}/filters`: обязательный точный slug активной категории (1..120, canonical slug); только `cursor`, `pageSize` 1..10, default 10. Независим от поиска/бренда/фильтров; не наследует определения. Страницы по `code ASC` (C). Текущие ACTIVE filterable определения с хотя бы одним значением в текущей PUBLISHED редакции доступного в `/products` товара точной категории. Требовать также `filterable_snapshot=true` (DB trigger сохраняет semantic flags после первого значения). Не читать label из текущего служебного определения: брать опубликованный snapshot из наиболее поздней публикации (`published_at DESC NULLS LAST, product slug COLLATE "C" ASC` — slug уникален); код, тип и unit из snapshot. Не возвращать значения TEXT/numeric/boolean, min/max, staff ID, source или счётчики.

| valueType         | operators (по порядку) |
| ----------------- | ---------------------- |
| TEXT              | eq, contains           |
| DECIMAL / INTEGER | eq, gte, lte           |
| BOOLEAN / ENUM    | eq                     |

Элемент: `code` (2..80, canonical attribute code), `label` (1..160), `valueType`, `unitCode` (string ≤32 или null), `unitLabel` (string ≤48 или null), `operators`, и только для ENUM обязательный `enumOptions`: от 1 до 200 уникальных `{code,label}` (canonical ENUM code, label 1..160), по code ASC C, только действительно встречающиеся в текущих публичных редакциях значения, остающиеся допустимыми в действующем определении. Каждый label — опубликованный snapshot, тот же tie-break. Семантические поля/ENUM options immutable после первого значения по DB trigger. Верхний предел 200 — существующий staff contract/service; если в некорректных данных встречается 201-я допустимая опция, fail closed INTERNAL_ERROR, не молча урезать результат. Не возвращать непубликованные опции.

## Envelope, курсоры и ошибки

Оба возвращают `{data,meta:{requestId,pageSize,nextCursor}}`, `nextCursor` = null в конце; получить максимум pageSize+1 keys, затем только bounded данные страницы; без count/full product export. Для неизменных данных cursor deterministic, конкурентная публикация/архив не обещает snapshot pagination. Курсор opaque unpadded canonical base64url (1..256 ASCII символов), кодирует version tag, SHA-256 канонического контекста и последний публичный slug/code, без private identifiers. Контекст включает endpoint, exact categorySlug/path, для brands — default/normalized includeDescendants, непустой q и отсортированные triples фильтров (AND, без дубликатов); порядок условий и pageSize не влияет на scope. Не credential, не authorization; каждый запрос заново ограничен текущей опубликованной выборкой. Bad encoding, version, key, wrong endpoint/query/category scope — 400 VALIDATION_ERROR. Никаких offset/page/total для новых ручек.

Ошибки: стандартный CatalogError, 400 VALIDATION_ERROR (неизвестный query key, неправильные slug/filter/pageSize/cursor, scope mismatch), 404 NOT_FOUND для отсутствующей/неактивной выбранной категории, 500 INTERNAL_ERROR, 503 DEPENDENCY_UNAVAILABLE по существующей общей политике. Для активной пустой категории или без совпадений — 200 data[]/nextCursor null. Non-ENUM enumOptions отсутствует (не null). Существующие filters: max40, decoded length 3..240, exact category и явно false для технических условий, duplicate code/op invalid, прежние типизированные grammar/operator validation. Валидация старых `/products` остаётся прежней, включая порядок ошибок.

## Приёмка

- Golden regression: удаление только двух согласованных операций, новых schemas и amendment metadata из 1.1.0 восстанавливает точный JSON 1.0.0. Проверка генератора/клиента/runtime routes; 33 операции (28 staff + 5 public), никаких иных добавлений.
- PostgreSQL/HTTP: бренд после >100 товаров, no duplicates, context q/category/descendants/filter, absent brand, empty/invalid/archived scope, malformed/foreign cursors; technical scope exact, sibling/child collision, active+filterable only, enum used published only, published snapshot rename and deterministic ties, draft/pending/old revisions/archives excluded; public projection exact, bounds, old /products semantics.
- M2-CAT-01 не закрыт без UI и независимого review/test gates; нет разрешения на production, migrations, deployment, М3–М5.
