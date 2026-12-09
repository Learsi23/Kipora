-- Creates the least-privileged role the API runs as.
-- Run ONCE per database, connected as the OWNER role (the role that runs migrations).
-- Docker runs it automatically on first start; on Neon you run it yourself (chapter 15).
--
-- The password below is for local development only. In production, create the role
-- with a long random password from a password manager.

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tiendaza_app') THEN
        CREATE ROLE tiendaza_app
            LOGIN
            PASSWORD 'tiendaza_app_dev'
            NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
    END IF;
END $$;

-- May connect and use the schema, but not create tables in it.
DO $$
BEGIN
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO tiendaza_app', current_database());
END $$;

GRANT USAGE ON SCHEMA public TO tiendaza_app;

-- Every table the owner creates from now on (that is, every migration) can be read and
-- written by the app. The app never gets ALTER, DROP or TRUNCATE.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO tiendaza_app;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
    GRANT USAGE, SELECT ON SEQUENCES TO tiendaza_app;

-- Tables that already exist (if the script is run after the first migration).
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO tiendaza_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO tiendaza_app;
