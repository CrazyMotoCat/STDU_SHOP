#!/usr/bin/env bash
# Independent hosted synthetic A04 private-quote-only proof. No publication,
# deployment, real M3/M4, production, Docker or external transports.
set -euo pipefail
umask 077
test "$RUNNER_ENVIRONMENT" = github-hosted
test "$RUNNER_OS" = Linux
test "$(id -u)" != 0
[[ "$GITHUB_SHA" =~ ^[0-9a-f]{40}$ ]]
test "$(git rev-parse --show-toplevel)" = "$(pwd -P)"
test "$(node --version)" = v24.19.0
test "$(pnpm --version)" = 11.25.0
readonly tested_sha="$GITHUB_SHA"
readonly tested_tree="$(git rev-parse 'HEAD^{tree}')"
[[ "$tested_tree" =~ ^[0-9a-f]{40}$ ]]
verify_checkout() {
  test "$(git rev-parse HEAD)" = "$tested_sha" &&
    test "$(git rev-parse 'HEAD^{tree}')" = "$tested_tree" &&
    test -z "$(git status --porcelain --untracked-files=no)"
}
verify_checkout
node --test scripts/ci/m5-a04-native-receipt.node.mjs
# No inherited deployment routing/owner/fixture credentials or ambient .env.
# Runtime proofs below also receive only a bounded explicit env, never the CI
# token or unrelated credentials. The native harness generates its own secrets.
while IFS= read -r key; do
  if [[ "$key" =~ ^(PG[A-Z0-9_]+|M46_.*|M4_ISOLATED.*|SEC_API_.*|M5_.*|MIGRATION_DATABASE_URL|STAFF_DATABASE_URL|DATABASE_URL|REDIS_URL|OWNER_DATABASE_URL|FIXTURE_DATABASE_URL|M5_DEVELOPMENT_ISOLATED)$ ]]; then
    echo 'Refusing ambient runtime/owner/deployment routing' >&2
    exit 1
  fi
done < <(compgen -e)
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
work="$(mktemp -d "$RUNNER_TEMP/m5-a04-native-XXXXXXXX")"
chmod 700 "$work"
mkdir "$work/tools"
# Same exact sources/digests and toolchain dependencies as A01/A02-P/A02-C/A02-L/A03 and
# scripts/ci/r1-018-native-hosted.sh. No unverified binary or remote shell.
sudo -n apt-get update -qq
sudo -n apt-get install -y --no-install-recommends build-essential bison flex pkg-config libreadline-dev zlib1g-dev libicu-dev
curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --connect-timeout 15 --max-time 180 --retry 2 --retry-all-errors https://ftp.postgresql.org/pub/source/v18.6/postgresql-18.6.tar.bz2 --output "$work/tools/postgresql-18.6.tar.bz2"
curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --connect-timeout 15 --max-time 180 --retry 2 --retry-all-errors https://download.redis.io/releases/redis-8.10.1.tar.gz --output "$work/tools/redis-8.10.1.tar.gz"
(
  cd "$work/tools"
  printf '%s\n' '555610c24d53e4316da5b7d3fc25c279d96856d5e0e23ee308c328c5fa881d9f  postgresql-18.6.tar.bz2' '60166c95ab7aedaa9dfe516de685be0a4dd87be95ded59ba429df14c13f1b663  redis-8.10.1.tar.gz' | sha256sum --check --strict
  tar -xjf postgresql-18.6.tar.bz2
  tar -xzf redis-8.10.1.tar.gz
  cd postgresql-18.6
  ./configure --prefix="$work/pg" >"$work/postgres-configure.log" 2>&1
  make -j2 >"$work/postgres-build.log" 2>&1
  make install >"$work/postgres-install.log" 2>&1
  make -C "$work/tools/redis-8.10.1/src" -j2 MALLOC=libc OPT=-O2 redis-server redis-cli >"$work/redis-build.log" 2>&1
)
pnpm install --frozen-lockfile
verify_checkout
readonly pg_bin="$work/pg/bin"
readonly redis_bin="$work/tools/redis-8.10.1/src/redis-server"
clean_env=(env -i "PATH=$PATH" "HOME=$HOME" LANG=C LC_ALL=C "LD_LIBRARY_PATH=$work/pg/lib" CHECKPOINT_DISABLE=1 NO_COLOR=1 FORCE_COLOR=0)
identity_marker() {
  printf 'A04_NATIVE_IDENTITY_%s {"mode":"%s","testedSha":"%s","tree":"%s"}\n' "$1" "$2" "$tested_sha" "$tested_tree"
}
# Exact beginning/end identity bound to each fresh owned native proof. All
# diagnostics are private logs, not echoed/uploaded, including upon failure.
# Explicit returns matter because callers test function exit statuses.
run_proof() {
  local mode="$1" logfile="$2"
  shift 2
  verify_checkout || return 1
  {
    identity_marker BEGIN "$mode" || return 1
    "$@" || return 1
    verify_checkout || return 1
    identity_marker END "$mode" || return 1
  } >"$logfile" 2>&1
}
# Three entirely separate owned fixtures on the exact checkout. Installation
# alone proves the predecessor direct lineage and guarded 07 marker/ACL/history
# with PG18.6 (no app/Redis). Direct domain and ordinary HTTP each independently
# create their own PG18.6 + Redis8.10.1 and restricted Nest child, genuine prior
# histories and guarded 07 upgrade. Direct mode is not HTTP acceptance.
if ! run_proof INSTALL_ONLY "$work/install-only.log" "${clean_env[@]}" "M5_A04_PG_BIN=$pg_bin" node --import tsx apps/api/test/m5-development/a04/schema-native.mjs --install-only; then
  echo 'A04 isolated native install proof failed; private diagnostics not published' >&2
  exit 1
fi
if ! run_proof DIRECT_SCHEMA_PROOF "$work/direct-schema-proof.log" "${clean_env[@]}" "M5_A04_PG_BIN=$pg_bin" "M5_A04_REDIS_BIN=$redis_bin" node --import tsx scripts/m5-a04-quote-acceptance.mjs --direct-schema-proof; then
  echo 'A04 isolated native direct quote proof failed; private diagnostics not published' >&2
  exit 1
fi
if ! run_proof HTTP_RUNTIME "$work/http-runtime.log" "${clean_env[@]}" "M5_A04_PG_BIN=$pg_bin" "M5_A04_REDIS_BIN=$redis_bin" node --import tsx scripts/m5-a04-quote-acceptance.mjs; then
  echo 'A04 isolated native enhanced HTTP proof failed; private diagnostics not published' >&2
  exit 1
fi
verify_checkout
# Parser publishes only exact bounded acceptance evidence, no raw test logs,
# fixture files or credentials. Script zero status alone is not green proof.
node scripts/ci/m5-a04-native-receipt.mjs "$work/install-only.log" "$work/direct-schema-proof.log" "$work/http-runtime.log" "$tested_sha" "$tested_tree"
verify_checkout
printf 'A04_HOSTED_PASS:%s:%s\n' "$tested_sha" "$tested_tree"
