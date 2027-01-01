# R1 · Архитектура работающего фундамента

[Архитектурная спецификация](../spec/04_ARCHITECTURE.md) описывает целевой R1. Схемы здесь отражают базовый Compose, локальные режимы и правила проверки на исходной ревизии M0/M1. Подробные границы доступных бизнес-срезов определяет [матрица](REQUIREMENTS_TRACEABILITY.md).

## Сервисы и хранилища

```mermaid
flowchart LR
  Browser[Браузер] --> Web[Next.js]
  Browser -->|Публичный или staff API| API[NestJS]
  Web -->|SSR и readiness| API
  API --> PG[(PostgreSQL)]
  API --> Redis[(Redis)]
  API --> Files[(Private files)]
  API -->|Внутреннее извлечение| Py[FastAPI]
  Py -->|Readiness| API
```

[Compose](../../infra/compose/compose.yaml) публикует Web и API на loopback. У FastAPI нет опубликованного порта в этом режиме. NestJS владеет разрешениями, публикацией, бизнес-командами и хранилищем. Потоки изолированного сканирования и обработки документов описаны в [ADR-005](../adr/ADR-005-malware-scanning.md) и [приёмке M4.6](../plans/M4_6_ACCEPTANCE.md).

## Зависимости пакетов

```mermaid
flowchart LR
  Web[apps/web] --> Staff[staff-client]
  Web --> Catalog[catalog-client]
  Web --> Content[content-client]
  Contracts[OpenAPI snapshots] --> Staff
  Contracts --> Catalog
  Contracts --> Content
  API[apps/api] --> Prisma[Prisma schema and migrations]
  Python[services/ingestion] --> UV[uv.lock]
```

Рабочая область [pnpm-workspace](../../pnpm-workspace.yaml) включает `apps/*` и `packages/*`; схема `apps/api` и транспорт клиентов имеют разных владельцев. Из OpenAPI генерируются TypeScript-схемы клиентов; HTTP-транспорт [staff-client](../../packages/staff-client/src/client.ts) поддерживается отдельно. [Contract runner](../../scripts/ci/contracts.sh) проверяет контракты и часть экспортов; дополнительные проверки клиентов и маршрутов вызываются отдельными шагами [FAST](../../.github/workflows/ci-fast.yml) и [FULL](../../.github/workflows/ci-full.yml). Исходный TypeScript сервера и Python не служат модулями для импорта в Next.js. Границу исходных импортов, включая type-only, проверяет [foundation check](../../scripts/ci/foundation-docs.node.mjs); это статическая проверка, не анализ произвольной динамической загрузки.

## Взаимодействие при проверке готовности

```mermaid
sequenceDiagram
  participant W as Next.js
  participant P as FastAPI
  participant A as NestJS
  participant D as PostgreSQL
  participant R as Redis
  W->>A: GET /health/ready
  P->>A: GET /health/ready
  par SQL
    A->>D: SELECT 1
  and Redis
    A->>R: PING
  end
  A-->>W: 200 или 503
  A-->>P: 200 или 503
```

`/health/live` не зависит от БД и Redis. Формат ответов описан в [контракте](../contracts/R1-001-foundation.md). Детали подключения, пароли и сетевые ошибки драйверов остаются внутри процесса.

## Жизненный цикл smoke

```mermaid
flowchart LR
  Pre[Проверка портов и Docker] --> Create[Создание tmpfs-проекта и журнал ID]
  Create --> Deps[Старт PostgreSQL и Redis]
  Deps --> Role[Подготовка роли и миграции]
  Role --> App[Старт приложений]
  App --> Proof[Readiness, liveness, потери зависимостей]
  Proof --> End[Остановка и проверка удаления ресурсов]
```

Обычный Compose запускается с уже подготовленной схемой. [Runbook](../operations/R1_LOCAL_OPERATIONS.md) описывает оба режима. Сессии loopback используют фиксированный origin 3000 и bind 3001, как требует действующий профиль. Альтернативный Web-порт smoke подходит для проверок публичной страницы и health.

## PostgreSQL, Redis и восстановление

```mermaid
flowchart LR
  Worker[NestJS worker] --> State[(Задание, staging и outbox в PostgreSQL)]
  Worker --> Queue[(Сигналы в Redis)]
  Queue --> Worker
  DB[(PostgreSQL)] --> Pair[Парная копия]
  Original[(Неизменяемые приватные файлы)] --> Pair
  Pair --> Restore[Независимый изолированный restore]
```

Редакции, задания и бизнес-история принадлежат PostgreSQL. Redis обслуживает доставку и временные состояния. Правила повторяемых сигналов и staging зафиксированы в [R1-008B](../contracts/R1-008B-ingestion-contract.md). Версии схемы и модели работы с файлами описаны в [ADR-001](../adr/ADR-001-orm-migrations.md) и [ADR-004](../adr/ADR-004-file-storage.md). Парная копия отдельно проверялась на M4.6 и хранит привязку файла к метаданным БД.

## CI

```mermaid
flowchart TD
  PR[Кандидат PR] --> Fast[FAST CI]
  PR --> Plan[Классификация изменений FULL]
  Plan --> Proof[Применимые runtime jobs и отдельные доказательства]
  Fast --> Rule[GitHub merge rules]
  Proof --> Rule
  Rule --> Main[Точная интегрированная main]
  Main --> Full[FULL CI после push]
```

В [FAST](../../.github/workflows/ci-fast.yml) параллельны JavaScript, Python и контракты. [FULL](../../.github/workflows/ci-full.yml) использует классификатор с безопасным выбором полного прогона для неизвестных путей и отдельные сценарии M4.6. Итоговый gate учитывает требуемые компоненты кандидата.

## Порядок релиза

```mermaid
flowchart LR
  M0[М0 требования и ADR] --> M1[М1 фундамент]
  M1 --> M2[М2 каталог]
  M1 --> M3[М3 поставщики]
  M1 --> M4[М4 заявки и инженерия]
  M2 --> M3
  M2 --> M4
  M3 --> M5[М5 калькуляция и КП]
  M4 --> M5
  M5 --> M6[М6 приёмка и запуск]
```

[Дорожная карта](../plans/R1_COMPLETION_ROADMAP.md) хранит состояние вех и release gates. При изменении архитектуры укажите требование, совместимость и обратимость в ADR. Изменения FROZEN проходят владельца контракта, согласование новых правил при необходимости, версионирование, регенерацию зависимых клиентов и профильные тесты. Действующие ADR доступны в [каталоге](../adr).
