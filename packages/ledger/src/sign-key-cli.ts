/**
 * Creates an Ed25519 key pair to sign the ledger.   Usage: pnpm sign:key [id]
 * The private key is printed once: keep it in a password manager / secrets manager, never in Git.
 */
import { generateSigningKeys } from "./sign.ts";

const { privateKey, publicKey } = generateSigningKeys(process.argv[2]);
console.log("\nNew ledger signing key (shown once):\n");
console.log(`  KIPORA_SIGNING_KEY=${privateKey}      <- private: only on the server, in .env or a secrets manager`);
console.log(`  KIPORA_VERIFY_KEYS=${publicKey}      <- public: give it to anyone who must check the ledger\n`);
console.log("To rotate: create a new key, use it for signing, and keep the old PUBLIC key in KIPORA_VERIFY_KEYS (comma separated).\n");
