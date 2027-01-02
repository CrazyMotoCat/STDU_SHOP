#!/usr/bin/env bash
# Independent synthetic Linux job. No deployment, service reuse, real grants,
# vendor scanning, PDF admission, or public content cutover.
set -euo pipefail
test "$RUNNER_ENVIRONMENT" = github-hosted
test "$RUNNER_OS" = Linux
test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
test -z "$(git status --porcelain --untracked-files=no)"
test "$(node --version)" = v24.19.0
test "$(pnpm --version)" = 11.25.0
# Refuse ambient credential files before any dependency setup or Next build.
# Only inspect names; do not read/rename/delete operator configuration.
shopt -s nullglob
for directory in . apps/api apps/web services/ingestion apps/web/.next/standalone/apps/web; do
  for entry in "$directory"/.env*; do
    if [[ "$entry" != "$directory/.env.example" || ! -f "$entry" || -L "$entry" ]]; then
      echo 'Refusing a checkout containing ambient environment files' >&2
      exit 1
    fi
  done
done
shopt -u nullglob
# Exact source archives, no arbitrary downloaded binaries or shell.
work="$(mktemp -d "$RUNNER_TEMP/r1-018-native-XXXXXXXX")"
chmod 700 "$work"
mkdir "$work/tools"
sudo -n apt-get update -qq
sudo -n apt-get install -y --no-install-recommends build-essential bison flex pkg-config libreadline-dev zlib1g-dev libicu-dev
curl --fail --silent --show-error --location --proto '=https' --max-time 180 https://ftp.postgresql.org/pub/source/v18.6/postgresql-18.6.tar.bz2 --output "$work/tools/postgresql-18.6.tar.bz2"
curl --fail --silent --show-error --location --proto '=https' --max-time 180 https://download.redis.io/releases/redis-8.10.1.tar.gz --output "$work/tools/redis-8.10.1.tar.gz"
(
  cd "$work/tools"
  printf '%s\n' '555610c24d53e4316da5b7d3fc25c279d96856d5e0e23ee308c328c5fa881d9f  postgresql-18.6.tar.bz2' '60166c95ab7aedaa9dfe516de685be0a4dd87be95ded59ba429df14c13f1b663  redis-8.10.1.tar.gz' | sha256sum --check --strict
  tar -xjf postgresql-18.6.tar.bz2
  tar -xzf redis-8.10.1.tar.gz
  cd postgresql-18.6
  ./configure --prefix="$work/pg" >"$work/postgres-configure.log"
  make -j2 >"$work/postgres-build.log"
  make install >"$work/postgres-install.log"
  make -C "$work/tools/redis-8.10.1/src" -j2 MALLOC=libc OPT=-O2 redis-server redis-cli >"$work/redis-build.log"
)
# Do not create .env.local: native runner rejects any potentially real env file.
pnpm install --frozen-lockfile
# Separately named M1 DB subproof. Reuse ONLY the already pinned PG18.6 build.
node --test apps/api/scripts/operator-database.node.mjs
node apps/api/scripts/verify-operator-target.mjs --pg-bin "$work/pg/bin" --commit "$GITHUB_SHA" | tee "$work/m1-operator.log"
node scripts/ci/m1-operator-native-receipt.mjs "$work/m1-operator.log" "$GITHUB_SHA" "$(git rev-parse 'HEAD^{tree}')"
# M6 only: reuse the pinned binaries, never a DB/volume/key or backup artifact.
node --test scripts/rc09/guards.node.mjs
node scripts/rc09/rehearse.mjs --pg-bin "$work/pg/bin" --commit "$GITHUB_SHA" | tee "$work/rc09-recovery.json"
node scripts/rc09/receipt.mjs "$work/rc09-recovery.json" "$GITHUB_SHA" "$(git rev-parse 'HEAD^{tree}')"
pnpm --filter @stdu/api db:generate
pnpm exec playwright install --with-deps chromium
NEXT_PUBLIC_API_BASE_URL=/api NEXT_TELEMETRY_DISABLED=1 pnpm --filter @stdu/web build
standalone=apps/web/.next/standalone/apps/web
mkdir -p "$standalone/.next/static" "$standalone/public"
cp -a apps/web/.next/static/. "$standalone/.next/static/"
cp -a apps/web/public/. "$standalone/public/"
chromium="$(node -e 'console.log(require("playwright").chromium.executablePath())')"
python3 -B apps/api/test/m2_native_cleanup_test.py
python3 -B scripts/ci/test_r1_018_native_receipt.py
python3 -B apps/api/scripts/m2-catalog-acceptance-native.py --pg-bin "$work/pg/bin" --psql "$work/pg/bin/psql" --pg-lib "$work/pg/lib" --redis-bin "$work/tools/redis-8.10.1/src" --chromium "$chromium" --zone UTC --suites content content-browser cat03-closed-current --evidence "$work/evidence"
test -z "$(git status --porcelain --untracked-files=no)"
python3 -B scripts/ci/r1-018-native-receipt.py "$work/evidence" "$GITHUB_SHA" "$(git rev-parse 'HEAD^{tree}')"
