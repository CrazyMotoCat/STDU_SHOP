#!/usr/bin/env bash
# Independent hosted synthetic A01 proof. No app deployment, Docker, real data,
# ambient DB/Redis credentials, live M3/M4, cloud scanner or external notifications.
set -euo pipefail
test "$RUNNER_ENVIRONMENT" = github-hosted
test "$RUNNER_OS" = Linux
test "$(id -u)" != 0
test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
test -z "$(git status --porcelain --untracked-files=no)"
test "$(node --version)" = v24.19.0
test "$(pnpm --version)" = 11.25.0
node --test scripts/ci/m5-a01-native-receipt.node.mjs
# Same intentional no-ambient-env rule as the existing pinned native Linux job.
shopt -s nullglob
for directory in . apps/api apps/web services/ingestion; do
  for entry in "$directory"/.env*; do
    if [[ "$entry" != "$directory/.env.example" || ! -f "$entry" || -L "$entry" ]]; then
      echo 'Refusing a checkout containing ambient environment files' >&2
      exit 1
    fi
  done
done
shopt -u nullglob
work="$(mktemp -d "$RUNNER_TEMP/m5-a01-native-XXXXXXXX")"
chmod 700 "$work"
mkdir "$work/tools"
# Exact publicly identified sources and archive digests already pinned by
# scripts/ci/r1-018-native-hosted.sh. No unverified binary or downloaded shell.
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
pnpm install --frozen-lockfile
export M5_A01_PG_BIN="$work/pg/bin"
export M5_A01_REDIS_BIN="$work/tools/redis-8.10.1/src/redis-server"
export LD_LIBRARY_PATH="$work/pg/lib"
# Distinct runs, fresh clusters, authenticated own PG/Redis each; neither
# can use a prior owned database or a shared service. Both must exit zero only
# after verifying own process shutdown. No private diagnostic artifact upload.
node --import tsx scripts/m5-a01-acceptance.mjs --schema-proof | tee "$work/schema-proof.log"
node --import tsx scripts/m5-a01-acceptance.mjs | tee "$work/http-runtime.log"
test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
test -z "$(git status --porcelain --untracked-files=no)"
# Record only bounded non-secret proof counts and exact git identity; never
# archive the private native labs (they contain synthetic test credentials).
node scripts/ci/m5-a01-native-receipt.mjs "$work/schema-proof.log" "$work/http-runtime.log" "$GITHUB_SHA" "$(git rev-parse 'HEAD^{tree}')"
printf 'A01_HOSTED_PASS:%s:%s\n' "$GITHUB_SHA" "$(git rev-parse 'HEAD^{tree}')"
