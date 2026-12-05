/**
 * Encryption at rest: wraps any Store so the database only holds ciphertext for the sensitive parts.
 *
 *   const store = encryptedStore(postgresStore(url), parseEncryptionKeys(process.env.KIPORA_ENCRYPTION_KEYS));
 *
 *  - AES-256-GCM: confidentiality plus integrity (a modified ciphertext fails to decrypt).
 *  - What is encrypted: run input/output and every event payload field EXCEPT a few routing fields
 *    (tool, model, stepKey, costUsd...) that the engine and the cost panel need to query.
 *  - Each ciphertext is bound to its place (run id + seq), so it cannot be moved to another event.
 *  - The hash chain is computed over the plain payload (before encryption), so verify() still works.
 *  - Several keys: encrypt with the first, decrypt with any. To rotate, put a new key first and keep the old ones.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { KiporaEvent, RunRecord, Store, VectorStore } from "./types.ts";

export interface EncryptionKeys {
  /** Id of the key used to encrypt (the first one given). */
  current: string;
  keys: Map<string, Buffer>;
}

/** Payload fields that stay readable: needed for queries (rate limits, cost panel) and for auditing at a glance. */
export const CLEAR_FIELDS = new Set([
  "stepKey", "tool", "model", "tier", "toTier", "from", "to", "reason", "effect", "executed", "invalid", "untrusted",
  "taintedBy", "rejected", "costUsd", "tokensIn", "tokensOut", "latencyMs", "code", "previousStatus", "decision", "by",
  "notifier", "agent", "workflow", "privacy", "name", "until", "attempt", "final", "childRunId", "status", "parent",
  "rateLimited", "deniedBy", "skippedByHuman", "retry", "unsafe", "signal",
  "upToSeq", "signedHash", "signedAt", "keyId", "signature",
]);

const PREFIX = "kenc1";

/** Generates a new random key, as "id:base64". */
export function generateEncryptionKey(id = `k${Date.now().toString(36)}`): string {
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(id)) throw new Error(`Invalid key id "${id}"`);
  return `${id}:${randomBytes(32).toString("base64")}`;
}

/** Parses "k2:base64,k1:base64" (first = current). */
export function parseEncryptionKeys(spec: string | undefined): EncryptionKeys {
  if (!spec?.trim()) throw new Error("No encryption keys: set KIPORA_ENCRYPTION_KEYS (create one with `pnpm enc:key`)");
  const keys = new Map<string, Buffer>();
  let current = "";
  for (const part of spec.split(",").map((p) => p.trim()).filter(Boolean)) {
    const i = part.indexOf(":");
    const id = part.slice(0, i);
    const key = Buffer.from(part.slice(i + 1), "base64");
    if (i < 1 || !/^[A-Za-z0-9_-]{1,32}$/.test(id)) throw new Error(`Invalid encryption key entry: expected "id:base64"`);
    if (key.length !== 32) throw new Error(`Encryption key "${id}" must be 32 bytes (base64 of 32 random bytes)`);
    if (keys.has(id)) throw new Error(`Encryption key "${id}" is duplicated`);
    keys.set(id, key);
    current ||= id;
  }
  return { current, keys };
}

class Cipher {
  constructor(private readonly k: EncryptionKeys) {}

  seal(value: unknown, aad: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.k.keys.get(this.k.current)!, iv);
    c.setAAD(Buffer.from(aad));
    const body = Buffer.concat([c.update(JSON.stringify(value ?? null), "utf8"), c.final()]);
    return [PREFIX, this.k.current, iv.toString("base64"), c.getAuthTag().toString("base64"), body.toString("base64")].join(":");
  }

  open(sealed: string, aad: string): unknown {
    const [prefix, id, iv, tag, body] = sealed.split(":");
    const key = id ? this.k.keys.get(id) : undefined;
    if (prefix !== PREFIX || !key || !iv || !tag || body === undefined) {
      throw new Error(`Cannot decrypt: ${prefix !== PREFIX ? "unknown format" : `key "${id}" is not configured`}`);
    }
    const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
    d.setAAD(Buffer.from(aad));
    d.setAuthTag(Buffer.from(tag, "base64"));
    return JSON.parse(Buffer.concat([d.update(Buffer.from(body, "base64")), d.final()]).toString("utf8"));
  }
}

const isSealed = (v: unknown): v is { _enc: string } =>
  typeof v === "object" && v !== null && typeof (v as any)._enc === "string" && Object.keys(v).length === 1;

/** Wraps a store: everything written is encrypted, everything read is decrypted. */
export function encryptedStore(inner: Store, keys: EncryptionKeys): Store {
  const cipher = new Cipher(keys);
  const sealRun = <T extends Partial<RunRecord>>(id: string, r: T): T => ({
    ...r,
    ...("input" in r ? { input: { _enc: cipher.seal(r.input, `${id}:input`) } } : {}),
    ...("output" in r ? { output: r.output == null ? null : { _enc: cipher.seal(r.output, `${id}:output`) } } : {}),
  });
  const openRun = (r: RunRecord): RunRecord => ({
    ...r,
    input: isSealed(r.input) ? cipher.open(r.input._enc, `${r.id}:input`) : r.input,
    output: isSealed(r.output) ? cipher.open(r.output._enc, `${r.id}:output`) : r.output,
  });
  const openEvent = (e: KiporaEvent): KiporaEvent => {
    const { _enc, ...clear } = e.payload;
    if (typeof _enc !== "string") return e;
    return { ...e, payload: { ...clear, ...(cipher.open(_enc, `${e.runId}:${e.seq}`) as Record<string, unknown>) } };
  };

  const wrapped: Store = {
    createRun: (run) => inner.createRun(sealRun(run.id, run)),
    updateRun: (id, patch) => inner.updateRun(id, sealRun(id, patch)),
    getRun: async (id) => {
      const r = await inner.getRun(id);
      return r && openRun(r);
    },
    appendEvent: (e) => {
      const clear: Record<string, unknown> = {};
      const secret: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(e.payload)) (CLEAR_FIELDS.has(k) ? clear : secret)[k] = v;
      const payload = Object.keys(secret).length ? { ...clear, _enc: cipher.seal(secret, `${e.runId}:${e.seq}`) } : clear;
      return inner.appendEvent({ ...e, payload });
    },
    listEvents: async (runId) => (await inner.listEvents(runId)).map(openEvent),
  };
  if (inner.acquireRunLock) wrapped.acquireRunLock = (id) => inner.acquireRunLock!(id);
  if (inner.countToolCalls) wrapped.countToolCalls = (tool, since) => inner.countToolCalls!(tool, since);
  if (inner.listRuns) wrapped.listRuns = async (f) => (await inner.listRuns!(f)).map(openRun);
  if (inner.listDueRuns) wrapped.listDueRuns = async (now, limit) => (await inner.listDueRuns!(now, limit)).map(openRun);
  if (inner.costReport) wrapped.costReport = (q) => inner.costReport!(q);
  return wrapped;
}

/**
 * Wraps a vector store so the stored text is encrypted. The embeddings and the metadata stay readable
 * (they are needed to search and filter): never put secrets in metadata. Embeddings can leak a little
 * about the text (topics), so treat the vector database as sensitive anyway.
 */
export function encryptedVectorStore(inner: VectorStore, keys: EncryptionKeys): VectorStore {
  const cipher = new Cipher(keys);
  return {
    upsert: (records) => inner.upsert(records.map((r) => ({ ...r, text: cipher.seal(r.text, `${r.namespace}:${r.id}`) as string }))),
    search: async (namespace, embedding, k, where) =>
      (await inner.search(namespace, embedding, k, where)).map((m) => ({ ...m, text: cipher.open(m.text, `${namespace}:${m.id}`) as string })),
    delete: (namespace, where) => inner.delete(namespace, where),
    count: (namespace) => inner.count(namespace),
  };
}
