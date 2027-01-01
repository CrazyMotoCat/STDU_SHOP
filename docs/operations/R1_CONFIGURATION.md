# Конфигурация локального фундамента R1

Для воспроизводимого локального запуска начните с [README](../../README.md) и [порядка эксплуатации](R1_LOCAL_OPERATIONS.md). [Шаблон](../../.env.example) перечисляет ключи без паролей. `pnpm env:init` создаёт игнорируемый `.env.local` и дополняет поддерживаемые старые конфигурации. Повторный запуск с актуальным файлом сохраняет его байты. Перейдя на другой порт PostgreSQL или Redis, согласуйте соответствующие URL в локальном файле.

## Идентификация среды и базовые сервисы

| Ключ                                    | Потребитель                   | Допустимые значения, обязательность и локальный default                                                                                                                                                        |
| --------------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `APP_ENV`                               | Compose, NestJS, ops          | Обязателен. API принимает `development` или `production`. Dev и синтетические smoke используют `development`.                                                                                                  |
| `NODE_ENV`                              | Node.js и Next.js             | Compose runtime задаёт `production` для сборок и запуска оптимизированного кода. `NODE_ENV` не выбирает авторизацию или профиль данных.                                                                        |
| `POSTGRES_USER`, `POSTGRES_DB`          | Compose PostgreSQL            | Обязательные имена инициализируемых пользователя и БД. Локально оба `stdu`.                                                                                                                                    |
| `POSTGRES_PASSWORD`, `REDIS_PASSWORD`   | Compose и локальные URL       | Обязательные секреты. Локально генерируются независимо.                                                                                                                                                        |
| `POSTGRES_HOST_PORT`, `REDIS_HOST_PORT` | Host Compose override         | Обязательные свободные loopback-порты для режима host. Defaults в `.env.local` — `15432` и `16379`.                                                                                                            |
| `MIGRATION_DATABASE_URL`                | Prisma, отдельный provisioner | PostgreSQL URL владельца схемы. Обязателен для миграций и подготовки роли. Используется в явной операции с разрешённым стендом.                                                                                |
| `STAFF_DATABASE_URL`, `DATABASE_URL`    | NestJS host                   | Обязателен один PostgreSQL URL роли приложения. Конфигурация предпочитает `STAFF_DATABASE_URL`. Локальный шаблон задаёт оба.                                                                                   |
| `STAFF_COMPOSE_DATABASE_URL`            | Compose API                   | Обязательный PostgreSQL URL роли приложения через локальное DNS-имя `postgres`. В контейнере передаётся как `DATABASE_URL`.                                                                                    |
| `STDU_RUNTIME_PASSWORD`                 | Provisioner роли              | Пароль роли `stdu_runtime`, минимум 32 символа. Локально создаётся отдельным генератором.                                                                                                                      |
| `REDIS_URL`                             | NestJS host и worker          | URL `redis:` или `rediss:`, обязателен. Compose формирует внутренний URL по имени `redis` и `REDIS_PASSWORD`.                                                                                                  |
| `FILE_STORAGE_ROOT`                     | NestJS storage                | Задайте путь к приватной области. Compose монтирует `/data/files`. Host development читает настройку процесса, smoke использует собственную scratch-область. CAT-03 требует одобренной Linux-семантики файлов. |

## HTTP и доверенные адреса

| Ключ                                         | Потребитель                       | Допустимые значения, обязательность и локальный default                                                                                                          |
| -------------------------------------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HOST`, `PORT`                               | NestJS                            | Defaults `127.0.0.1:3001`; порт — целое 1…65535. Профиль loopback закрепляет 3001. Compose слушает `0.0.0.0` в контейнере с публикацией на loopback.             |
| `STAFF_CONTAINER_BIND`                       | NestJS, Compose                   | `loopback` для compose-привязки. Задаётся базовым Compose, при прямом запуске не требуется.                                                                      |
| `COOKIE_PROFILE`, `STAFF_ORIGINS`            | NestJS                            | В dev `loopback` и точный `http://127.0.0.1:3000`. Для `https` API требует production и один HTTPS origin, совпадающий с `PUBLIC_WEB_ORIGIN`.                    |
| `PUBLIC_WEB_ORIGIN`, `TRUSTED_PROXY_ADDRESS` | NestJS HTTPS                      | Обязательны вместе в HTTPS-профиле. Точный HTTPS origin и IP доверенного proxy. В локальном loopback шаблоне пусты.                                              |
| `SESSION_HMAC_KEY`, `RATE_LIMIT_KEY`         | NestJS                            | Обязательные независимые секреты, каждый 64 шестнадцатеричных символа нижнего регистра. Локально генерируются независимо.                                        |
| `API_INTERNAL_URL`                           | Next.js server, FastAPI readiness | URL внутреннего NestJS. Host default `http://127.0.0.1:3001`; Compose задаёт `http://api:3001`. Для readiness обязателен.                                        |
| `NEXT_PUBLIC_API_BASE_URL`                   | Next.js build и браузер           | Для контейнера: точный `http://127.0.0.1:<порт>` при loopback или `/` при HTTPS. Значение публичное и встраивается при сборке; после изменения нужна пересборка. |
| `INGESTION_INTERNAL_URL`                     | NestJS                            | Внутренний URL FastAPI. Compose задаёт `http://ingestion:8000`; host runner `http://127.0.0.1:8000`.                                                             |

Профильные флаги включаются отдельными задачами. `SUPPLIER_INGESTION_WORKER_ENABLED` включается точным `true`; условия источников и worker указаны в [R1-008B](../contracts/R1-008B-ingestion-contract.md). `INQUIRY_PUBLIC_ENABLED` включает разрешённый dev-контур; `INQUIRY_UPLOAD_PROFILE` принимает `MVP_SAFE` (default) или `ENGINEERING_DOCUMENTS` согласно [политике вложений](../contracts/R1-010-attachment-security-policy.md). `RFQ_API_SUBMISSION_ENABLED` и `PUBLIC_SITE_INDEXING_ENABLED` по умолчанию выключены. Последний влияет на built SEO. Значения production определяются отдельно перед целевым развёртыванием.

## Web и HTTPS

Обычный локальный Compose использует `COOKIE_PROFILE=loopback` и публичный API `http://127.0.0.1:3001`. Для HTTPS-профиля задайте **до сборки** `COOKIE_PROFILE=https` и `NEXT_PUBLIC_API_BASE_URL=/`. Web-образ содержит неизменяемую для пользователя контейнера квитанцию профиля; несовпадение при запуске останавливает процесс. Простая смена runtime-переменной не меняет собранный браузерный код.

HTTPS требует настроенного TLS-прокси: направляйте `/v1/` и `/v2/` без изменения пути на API, остальные пути на web. Для API отдельно задайте `APP_ENV=production`, точный `PUBLIC_WEB_ORIGIN`, такой же единственный `STAFF_ORIGINS` и конкретный `TRUSTED_PROXY_ADDRESS`, который API действительно видит. Прокси должен перезаписывать, а не принимать от клиента заголовки пересылки. Не публикуйте API напрямую и не используйте доверие ко всем адресам. Это инструкция по конфигурации, не разрешение на развёртывание.

Пример маршрутизации для локальных upstream-портов (сертификат, домен и доверенный адрес задаёт оператор):

```nginx
location /v1/ {
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_pass http://127.0.0.1:3001;
}
location /v2/ {
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_pass http://127.0.0.1:3001;
}
location / {
    proxy_set_header Host $host;
    proxy_pass http://127.0.0.1:3000;
}
```

Рабочее место сотрудников открывается по `/staff`. Разделы показываются по подтверждённым правам; обязательная смена пароля блокирует переходы. Сервер самостоятельно проверяет каждую операцию.

## Переменные одноразовой проверки

`STDU_COMPOSE_PROJECT` задаёт имя обычного dev-проекта, default `stdu-shop-r1-001`. Smoke всегда выбирает отдельный ID и собственные credentials. `STDU_SMOKE_WEB_PORT` (default 3000), `STDU_SMOKE_POSTGRES_PORT` (fallback `POSTGRES_HOST_PORT`) и `STDU_SMOKE_REDIS_PORT` (fallback `REDIS_HOST_PORT`) задают альтернативные порты. `STDU_SMOKE_API_PORT` меняет опубликованный порт только в изолированном Compose smoke (default 3001); обычный Compose всегда проверяет 3000/3001. `STDU_SMOKE_INGESTION_PORT` применяется в host smoke (default 8000). R1-002 host API использует 3001. Порты должны быть свободны, различны и в диапазоне 1…65535. `STDU_ISOLATED_TEST` — внутренний флаг smoke для tmpfs override.

Порядок выбора Docker endpoint задан в [ops helper](../../scripts/lib.mjs). Если задан `DOCKER_CONTEXT`, используется он. Иначе `DOCKER_HOST` имеет приоритет над выбранным context. Локальные ops допускают Unix socket или named pipe, smoke сохраняет точную цель и идентификаторы ресурсов.
