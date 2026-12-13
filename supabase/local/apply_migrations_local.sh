#!/usr/bin/env bash
# Apply supabase/migrations to a plain PostgreSQL database, in order, one
# transaction per file. Stops at the first failure so the schema is never
# left half-applied.
#
# pg_cron is a Supabase-platform extension and is not installable on a stock
# PostgreSQL server. Its two statements per affected migration are replaced
# with a comment on the fly; the migration files themselves stay untouched.
#
# Usage: ./apply_migrations_local.sh [database]   (default: cats_local)
set -uo pipefail

MIG_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../migrations" && pwd)"
DB="${1:-cats_local}"
PSQL_USER="${PGUSER:-$(whoami)}"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

applied=0
for f in "$MIG_DIR"/0*.sql; do
  name="$(basename "$f")"
  sed -E \
    's|^CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA extensions;|-- [local] pg_cron unavailable on stock PostgreSQL|;
     s|^SELECT cron\.schedule\(.*\);|-- [local] pg_cron schedule skipped|' \
    "$f" > "$work/$name"

  if out=$(psql -U "$PSQL_USER" -d "$DB" -v ON_ERROR_STOP=1 --single-transaction \
             -q -f "$work/$name" 2>&1); then
    printf '  OK   %s\n' "$name"
    applied=$((applied + 1))
  else
    printf '  FAIL %s\n' "$name"
    printf '%s\n' "$out" | sed 's/^/       /' | head -20
    printf '\n%d migration(s) applied before the failure.\n' "$applied"
    exit 1
  fi
done

printf '\nAll %d migrations applied to %s.\n' "$applied" "$DB"
