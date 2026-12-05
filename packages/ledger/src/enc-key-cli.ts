/**
 * Creates an encryption key for KIPORA_ENCRYPTION_KEYS.   Usage: pnpm enc:key [id]
 * The key is printed once: store it in a password manager. Losing it means losing the encrypted data.
 */
import { generateEncryptionKey } from "./encrypt.ts";

const entry = generateEncryptionKey(process.argv[2]);
console.log(`\nNew encryption key (shown once, keep a copy in a password manager):\n\n  KIPORA_ENCRYPTION_KEYS=${entry}\n`);
console.log("To rotate: put the new key FIRST and keep the old ones after it, separated by commas.\n");
