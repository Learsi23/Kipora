/**
 * Checks an exported run (GET /runs/{id}/export) with no database and no server.
 *   pnpm ledger:verify run.json [--keys "k1:base64,k0:base64"]     (or KIPORA_VERIFY_KEYS in the environment)
 * Exit code 0 if the chain (and the signatures, with keys) check out, 1 otherwise.
 */
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { parsePublicKeys, verifyBundle, type RunBundle } from "./sign.ts";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { keys: { type: "string" } } });
const file = positionals[0];
if (!file) {
  console.log('Usage: pnpm ledger:verify <run.json> [--keys "id:base64,..."]');
  process.exit(1);
}
let keys: ReturnType<typeof parsePublicKeys> | undefined;
let bundle: RunBundle;
let r: ReturnType<typeof verifyBundle>;
try {
  const keysSpec = values.keys ?? process.env.KIPORA_VERIFY_KEYS;
  keys = keysSpec ? parsePublicKeys(keysSpec) : undefined;
  bundle = JSON.parse(await readFile(file, "utf8")) as RunBundle;
  r = verifyBundle(bundle, keys);
} catch (err) {
  console.error(`✘ ${(err as NodeJS.ErrnoException).code === "ENOENT" ? `File not found: ${file}` : err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
const s = r.signatures;
console.log(`Run ${bundle.run.id}: ${r.events} events`);
console.log(`  Hash chain:  ${r.brokenAt === undefined ? `✔ intact${r.erased ? ` (${r.erased} events with erased personal data: checked as links)` : ""}` : `✘ broken at event ${r.brokenAt}: ${r.reason}`}`);
const broken = r.brokenAt !== undefined;
console.log(`  Signatures:  ${s.count} found · ${!keys ? "not checked (no --keys)"
  : !s.valid ? `✘ ${s.errors.join("; ")}`
  : broken ? "the signatures themselves are genuine, but the events they cover were changed afterwards"
  : `✔ valid, cover events 1..${s.lastSignedSeq}`}`);
if (keys && s.valid && !broken && s.lastSignedSeq < r.events - 1) console.log(`  ! Events after ${s.lastSignedSeq} are not covered by a signature.`);
process.exitCode = r.ok ? 0 : 1;
