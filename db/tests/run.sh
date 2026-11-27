#!/usr/bin/env bash
# Applies all migrations to a fresh scratch database and runs the SQL tests.
# Usage: SCRATCH_DATABASE_URL=postgres://... db/tests/run.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${SCRATCH_DATABASE_URL:?set SCRATCH_DATABASE_URL to a throwaway database}"
DATABASE_URL_OWNER="$SCRATCH_DATABASE_URL" npx drizzle-kit migrate >/dev/null
for t in db/tests/rls_and_integrity.sql db/tests/category_seed.sql; do
  psql "$SCRATCH_DATABASE_URL" -q -v ON_ERROR_STOP=1 -f "$t" 2>&1 | sed -e 's/^psql:[^ ]* NOTICE:  //' -e '/^$/d'
done
