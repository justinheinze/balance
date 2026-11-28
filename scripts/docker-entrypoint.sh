#!/bin/sh
# Start-up for the Docker image (Dockerfile, docker-compose.yml).
#
# 1. Makes the secrets on first start and keeps them in /data/secrets.env, so
#    they survive restarts and upgrades: AUTH_SECRET, CONNECTION_SECRETS_KEY,
#    CRON_SECRET, the notification (VAPID) keys and the app role's database
#    password. Anything already set
#    in the environment wins.
# 2. Builds DATABASE_URL / DATABASE_URL_OWNER from the POSTGRES_* settings
#    when they aren't given outright.
# 3. Runs `pnpm db:setup` (migrations plus the app role), which is safe to
#    repeat, so every start brings the database up to date.
# 4. Starts the command (the web app by default) without the owner role.
set -eu

DATA_DIR="${DATA_DIR:-/data}"
SECRETS="$DATA_DIR/secrets.env"
umask 077

rand() { node -e "process.stdout.write(require('node:crypto').randomBytes($1).toString('$2'))"; }

if [ ! -f "$SECRETS" ]; then
  echo "[balance] First start: making secrets in $SECRETS"
  {
    echo "GENERATED_AUTH_SECRET=$(rand 32 base64)"
    echo "GENERATED_CONNECTION_SECRETS_KEY=$(rand 32 base64)"
    echo "GENERATED_CRON_SECRET=$(rand 24 hex)"
    echo "GENERATED_APP_DB_PASSWORD=$(rand 18 hex)"
  } > "$SECRETS"
fi
# Copies made before notifications existed: add their keys once.
if ! grep -q '^GENERATED_VAPID_PRIVATE_KEY=' "$SECRETS"; then
  node scripts/vapid-keys.mjs GENERATED_ >> "$SECRETS"
fi
. "$SECRETS"

export AUTH_SECRET="${AUTH_SECRET:-$GENERATED_AUTH_SECRET}"
export CONNECTION_SECRETS_KEY="${CONNECTION_SECRETS_KEY:-$GENERATED_CONNECTION_SECRETS_KEY}"
export CRON_SECRET="${CRON_SECRET:-$GENERATED_CRON_SECRET}"
export VAPID_PUBLIC_KEY="${VAPID_PUBLIC_KEY:-$GENERATED_VAPID_PUBLIC_KEY}"
export VAPID_PRIVATE_KEY="${VAPID_PRIVATE_KEY:-$GENERATED_VAPID_PRIVATE_KEY}"

PGHOST="${POSTGRES_HOST:-db}"
PGPORT="${POSTGRES_PORT:-5432}"
PGDB="${POSTGRES_DB:-balance}"
export DATABASE_URL_OWNER="${DATABASE_URL_OWNER:-postgres://${POSTGRES_USER:-balance}:${POSTGRES_PASSWORD:-balance}@$PGHOST:$PGPORT/$PGDB}"
export DATABASE_URL="${DATABASE_URL:-postgres://ledger_app_login:$GENERATED_APP_DB_PASSWORD@$PGHOST:$PGPORT/$PGDB}"
export FILE_STORAGE_DIR="${FILE_STORAGE_DIR:-$DATA_DIR/files}"
mkdir -p "$FILE_STORAGE_DIR"

if [ "${SKIP_DB_SETUP:-}" != "1" ]; then
  # Postgres can take a moment on the very first start, even after its health check.
  tries=0
  until node scripts/db-setup.mjs; do
    tries=$((tries + 1))
    [ "$tries" -ge 10 ] && { echo "[balance] Database setup failed 10 times; giving up."; exit 1; }
    echo "[balance] Database not ready, trying again in 3 seconds…"
    sleep 3
  done
fi

# The app itself never holds the owner role.
unset DATABASE_URL_OWNER POSTGRES_PASSWORD
umask 022
[ -z "${AUTH_RESEND_KEY:-}" ] && echo "[balance] No AUTH_RESEND_KEY: sign-in links are printed here. Run 'docker compose logs app' after asking for one."
echo "[balance] Starting on ${APP_URL:-http://localhost:${PORT:-3000}}"
exec "$@"
