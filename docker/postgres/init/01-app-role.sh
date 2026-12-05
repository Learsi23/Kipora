#!/bin/sh
# Runs once, the first time the database volume is created.
# Creates the low-privilege role the Kipora app connects with.
# Table permissions are granted later by `pnpm db:migrate` (see packages/store-postgres).
set -e
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<SQL
CREATE ROLE kipora_app LOGIN PASSWORD '${KIPORA_APP_PASSWORD}';
GRANT CONNECT ON DATABASE ${POSTGRES_DB} TO kipora_app;
GRANT USAGE ON SCHEMA public TO kipora_app;
SQL
