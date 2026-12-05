/**
 * Ledger signing (Ed25519).
 *
 * The hash chain proves that nobody changed ONE event without redoing every later hash. But whoever controls
 * the database could redo them all. A signature closes that gap: at the end of each execution Kipora signs the
 * head of the chain with a private key that does NOT live in the database. Rewriting history then needs that key.
 *
 *   pnpm sign:key k1                    → KIPORA_SIGNING_KEY (private, keep it secret) and the public key
 *   new Kipora({ ..., signer: parseSigningKey(process.env.KIPORA_SIGNING_KEY) })
 *   pnpm ledger:verify run.json --keys "k1:MCow..."   (anyone with the public key can check an export)
 */
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign as edSign, verify as edVerify, type KeyObject } from "node:crypto";
import { GENESIS, computeHash } from "./hash.ts";
import type { KiporaEvent, RunRecord } from "./types.ts";

export interface Signer {
  keyId: string;
  /** Base64 Ed25519 signature of the message. */
  sign(message: string): string;
  /** "keyId:base64(spki)", to hand out for verification. */
  publicKey: string;
}

const ID = /^[A-Za-z0-9_-]{1,32}$/;

/** A new key pair. The private part is shown once: keep it in your secrets manager. */
export function generateSigningKeys(id = `s${Date.now().toString(36)}`): { privateKey: string; publicKey: string } {
  if (!ID.test(id)) throw new Error(`Invalid key id "${id}"`);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    privateKey: `${id}:${privateKey.export({ type: "pkcs8", format: "der" }).toString("base64")}`,
    publicKey: `${id}:${publicKey.export({ type: "spki", format: "der" }).toString("base64")}`,
  };
}

function split(spec: string): [string, Buffer] {
  const i = spec.indexOf(":");
  const id = spec.slice(0, i).trim();
  if (i < 1 || !ID.test(id)) throw new Error('Invalid signing key: expected "id:base64"');
  return [id, Buffer.from(spec.slice(i + 1).trim(), "base64")];
}

/** Parses KIPORA_SIGNING_KEY ("id:base64(pkcs8)"). */
export function parseSigningKey(spec: string | undefined): Signer {
  if (!spec?.trim()) throw new Error("No signing key: set KIPORA_SIGNING_KEY (create one with `pnpm sign:key`)");
  const [keyId, der] = split(spec);
  let key: KeyObject;
  try {
    key = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  } catch {
    throw new Error(`Signing key "${keyId}" is not a valid Ed25519 private key`);
  }
  if (key.asymmetricKeyType !== "ed25519") throw new Error(`Signing key "${keyId}" must be Ed25519`);
  const pub = createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64");
  return { keyId, publicKey: `${keyId}:${pub}`, sign: (message) => edSign(null, Buffer.from(message), key).toString("base64") };
}

/** Parses "k2:base64,k1:base64" (public keys, spki). Keep old keys to check old signatures. */
export function parsePublicKeys(spec: string | undefined): Map<string, KeyObject> {
  const keys = new Map<string, KeyObject>();
  for (const part of (spec ?? "").split(",").map((p) => p.trim()).filter(Boolean)) {
    const [id, der] = split(part);
    try {
      keys.set(id, createPublicKey({ key: der, format: "der", type: "spki" }));
    } catch {
      throw new Error(`Public key "${id}" is not a valid Ed25519 public key`);
    }
  }
  return keys;
}

/** What gets signed: the run, the head of the chain, when and with which key. */
export function signedMessage(p: { runId: string; upToSeq: number; signedHash: string; signedAt: string; keyId: string }): string {
  return `kipora-ledger-v1|${p.runId}|${p.upToSeq}|${p.signedHash}|${p.signedAt}|${p.keyId}`;
}

/** Payload of a "run.signed" event for the given head. */
export function signHead(runId: string, head: { seq: number; hash: string }, signer: Signer, at = new Date()): Record<string, unknown> {
  const p = { runId, upToSeq: head.seq, signedHash: head.hash, signedAt: at.toISOString(), keyId: signer.keyId };
  return { upToSeq: p.upToSeq, signedHash: p.signedHash, signedAt: p.signedAt, keyId: p.keyId, signature: signer.sign(signedMessage(p)) };
}

export interface SignatureCheck {
  /** run.signed events found. */
  count: number;
  /** Every signature checked out (false if there are errors; true if there is nothing to check). */
  valid: boolean;
  /** Highest event covered by a valid signature. Events after it are not protected by a signature yet. */
  lastSignedSeq: number;
  errors: string[];
}

/**
 * Checks every run.signed event: it points at a real event with the same hash, and the signature is valid for
 * that key. Without public keys only the structure is checked (count and coverage), not the signatures.
 */
export function verifySignatures(events: KiporaEvent[], publicKeys?: Map<string, KeyObject>): SignatureCheck {
  const errors: string[] = [];
  let count = 0;
  let lastSignedSeq = 0;
  for (const e of events) {
    if (e.type !== "run.signed") continue;
    count++;
    const p = e.payload as { upToSeq?: number; signedHash?: string; signedAt?: string; keyId?: string; signature?: string };
    const target = events.find((x) => x.seq === p.upToSeq);
    if (!target || typeof p.upToSeq !== "number" || p.upToSeq >= e.seq) { errors.push(`event ${e.seq}: signs a missing event (${p.upToSeq})`); continue; }
    if (target.hash !== p.signedHash) { errors.push(`event ${e.seq}: event ${p.upToSeq} no longer has the signed hash`); continue; }
    if (publicKeys) {
      const key = p.keyId ? publicKeys.get(p.keyId) : undefined;
      if (!key) { errors.push(`event ${e.seq}: unknown signing key "${p.keyId}"`); continue; }
      const msg = signedMessage({ runId: e.runId, upToSeq: p.upToSeq, signedHash: p.signedHash!, signedAt: String(p.signedAt), keyId: p.keyId! });
      let ok = false;
      try {
        ok = edVerify(null, Buffer.from(msg), key, Buffer.from(String(p.signature), "base64"));
      } catch { /* malformed signature */ }
      if (!ok) { errors.push(`event ${e.seq}: invalid signature`); continue; }
    }
    lastSignedSeq = Math.max(lastSignedSeq, p.upToSeq);
  }
  return { count, valid: errors.length === 0, lastSignedSeq, errors };
}

/** A self-contained copy of a run, to archive or to hand to an auditor. */
export interface RunBundle {
  format: "kipora-run/1";
  exportedAt: string;
  run: RunRecord;
  events: KiporaEvent[];
}

export function exportBundle(run: RunRecord, events: KiporaEvent[]): RunBundle {
  return { format: "kipora-run/1", exportedAt: new Date().toISOString(), run, events };
}

/** Checks an exported run with no database: the hash chain and, with public keys, the signatures. */
export function verifyBundle(bundle: RunBundle, publicKeys?: Map<string, KeyObject>): {
  ok: boolean; events: number; brokenAt?: number; reason?: string; signatures: SignatureCheck;
} {
  if (bundle?.format !== "kipora-run/1" || !Array.isArray(bundle.events)) throw new Error("Not a Kipora run export (format kipora-run/1)");
  const events = bundle.events;
  let prev = GENESIS;
  for (const [i, e] of events.entries()) {
    const broken = (reason: string) => ({ ok: false, events: events.length, brokenAt: e.seq, reason, signatures: verifySignatures(events, publicKeys) });
    if (e.runId !== bundle.run.id) return broken("event of another run");
    if (e.seq !== i + 1) return broken("an event is missing or out of order");
    if (e.prevHash !== prev) return broken("prevHash does not match the previous event");
    if (computeHash(e) !== e.hash) return broken("the event content was modified");
    prev = e.hash;
  }
  const signatures = verifySignatures(events, publicKeys);
  return { ok: signatures.valid, events: events.length, ...(signatures.valid ? {} : { reason: signatures.errors.join("; ") }), signatures };
}
