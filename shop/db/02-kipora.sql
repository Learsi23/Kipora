-- Kipora keeps its ledger (runs, events, approvals) in its own database, next to the shop's
-- but separate: the agents never get a connection to the shop's tables, only its API.
-- Local development only: in production give Kipora its own role with a long random password.
CREATE ROLE kipora LOGIN PASSWORD 'kipora_dev' NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE DATABASE kipora OWNER kipora;
