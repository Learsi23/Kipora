/**
 * pnpm db:migrate
 * Creates Kipora's tables, triggers and grants. Reads KIPORA_PG_ADMIN_URL (and optionally KIPORA_PG_APP_ROLE) from .env.
 */
import { migrate } from "./index.ts";

const url = process.env.KIPORA_PG_ADMIN_URL;
if (!url) {
  console.error("KIPORA_PG_ADMIN_URL is not set. Copy .env.example to .env (or set the variable).");
  process.exit(1);
}
const appRole = process.env.KIPORA_PG_APP_ROLE ?? "kipora_app";
await migrate(url, { appRole });
console.log(`Kipora schema ready. App role "${appRole}" can read and append events, but never modify them.`);
