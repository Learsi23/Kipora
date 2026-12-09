// pnpm migrate: creates Kipora's tables in its own database (run once, and after upgrading Kipora).
import { migrate } from "@kipora/store-postgres";

await migrate(process.env.KIPORA_DATABASE_URL!);
console.log("Kipora's tables are ready.");
