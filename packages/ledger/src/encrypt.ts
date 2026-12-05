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
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { ERASED, subjectKey, type SubjectKeyRow, type SubjectKeyStore } from "./subjects.ts";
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
  "tenantId", "erasedRef", "knowledgeBases",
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

function aesSeal(key: Buffer, value: unknown, aad: string): string[] {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(aad));
  const body = Buffer.concat([c.update(JSON.stringify(value ?? null), "utf8"), c.final()]);
  return [iv.toString("base64"), c.getAuthTag().toString("base64"), body.toString("base64")];
}

function aesOpen(key: Buffer, [iv, tag, body]: string[], aad: string): unknown {
  if (!iv || !tag || body === undefined) throw new Error("Cannot decrypt: malformed ciphertext");
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(body, "base64")), d.final()]).toString("utf8"));
}

class Cipher {
  constructor(private readonly k: EncryptionKeys) {}

  seal(value: unknown, aad: string): string {
    return [PREFIX, this.k.current, ...aesSeal(this.k.keys.get(this.k.current)!, value, aad)].join(":");
  }

  open(sealed: string, aad: string): unknown {
    const [prefix, id, ...rest] = sealed.split(":");
    const key = id ? this.k.keys.get(id) : undefined;
    if (prefix !== PREFIX || !key) {
      throw new Error(`Cannot decrypt: ${prefix !== PREFIX ? "unknown format" : `key "${id}" is not configured`}`);
    }
    return aesOpen(key, rest, aad);
  }
}

const SUBJECT_PREFIX = "ksub1";
const REF_ROW = "_ref";

interface SubjectKey {
  kid: string;
  key: Buffer;
}

/** Per-person keys (see subjects.ts), wrapped with the master key. */
class SubjectKeys {
  private refSecret?: Promise<Buffer>;

  constructor(private readonly store: SubjectKeyStore, private readonly cipher: Cipher) {}

  /** Opaque, stable reference of a person: HMAC with a secret that only exists wrapped in the key table. */
  async ref(subject: string): Promise<string> {
    this.refSecret ??= this.createOrGet(REF_ROW).then((k) => k.key).catch((err) => {
      this.refSecret = undefined;
      throw new Error(
        `The subject key table cannot be opened with these master keys (${(err as Error).message}). ` +
        "It was created with another master key: configure that key too (KIPORA_ENCRYPTION_KEYS keeps old keys for reading).",
      );
    });
    return `sub_${createHmac("sha256", await this.refSecret).update(subject).digest("base64url").slice(0, 32)}`;
  }

  async get(ref: string): Promise<SubjectKey | undefined> {
    const row = await this.store.get(ref);
    return row ? this.unwrap(row) : undefined;
  }

  async createOrGet(ref: string): Promise<SubjectKey> {
    const existing = await this.store.get(ref);
    if (existing) return this.unwrap(existing);
    const fresh = { kid: randomBytes(6).toString("hex"), key: randomBytes(32).toString("base64") };
    const row = await this.store.create({ ref, wrappedKey: this.cipher.seal(fresh, `subject:${ref}`), createdAt: new Date().toISOString() });
    return this.unwrap(row);
  }

  erase(ref: string): Promise<boolean> {
    return this.store.delete(ref);
  }

  private unwrap(row: SubjectKeyRow): SubjectKey {
    const k = this.cipher.open(row.wrappedKey, `subject:${row.ref}`) as { kid: string; key: string };
    return { kid: k.kid, key: Buffer.from(k.key, "base64") };
  }
}

const isSealed = (v: unknown): v is { _enc: string } =>
  typeof v === "object" && v !== null && typeof (v as any)._enc === "string" && Object.keys(v).length === 1;

export interface EncryptedStoreOptions {
  /**
   * Per-person keys (GDPR right to erasure). Runs with a resourceId get their personal data encrypted with that
   * person's key, and store.eraseSubject() deletes the key. Without it, everything uses the master key.
   */
  subjects?: SubjectKeyStore;
}

/** Wraps a store: everything written is encrypted, everything read is decrypted. */
export function encryptedStore(inner: Store, keys: EncryptionKeys, opts: EncryptedStoreOptions = {}): Store {
  const cipher = new Cipher(keys);
  const subjects = opts.subjects ? new SubjectKeys(opts.subjects, cipher) : undefined;
  // runId -> subject reference (null = no person): to choose the key of each event.
  const runRefs = new Map<string, string | null>();
  const remember = (runId: string, ref: string | null) => {
    if (runRefs.size > 10_000) runRefs.clear();
    runRefs.set(runId, ref);
  };
  const refOfRun = async (runId: string): Promise<string | null> => {
    if (!subjects) return null;
    if (!runRefs.has(runId)) {
      const r = await inner.getRun(runId);
      remember(runId, typeof r?.resourceId === "string" && r.resourceId.startsWith("sub_") ? r.resourceId : null);
    }
    return runRefs.get(runId)!;
  };

  // Writing never uses a cached key: if another process just erased the person, a new key is created
  // (new data of a returning customer), and the old data stays unreadable.
  const seal = async (ref: string | null, value: unknown, aad: string): Promise<string> => {
    if (!ref || !subjects) return cipher.seal(value, aad);
    const k = await subjects.createOrGet(ref);
    return [SUBJECT_PREFIX, ref, k.kid, ...aesSeal(k.key, value, aad)].join(":");
  };
  /** Reads with a per-call cache. Returns ERASED when the person's key no longer exists. */
  const opener = () => {
    const cache = new Map<string, Promise<SubjectKey | undefined>>();
    return async (sealed: string, aad: string): Promise<unknown> => {
      if (!sealed.startsWith(`${SUBJECT_PREFIX}:`)) return cipher.open(sealed, aad);
      const [, ref, kid, ...rest] = sealed.split(":");
      if (!subjects) throw new Error("Cannot decrypt: data encrypted with a person's key, but no subject key store is configured");
      if (!cache.has(ref!)) cache.set(ref!, subjects.get(ref!));
      const k = await cache.get(ref!);
      // No key, or a newer key of the same person: this data was erased. A wrong tag with the right key is tampering (throws).
      if (!k || k.kid !== kid) return { ...ERASED };
      return aesOpen(k.key, rest, aad);
    };
  };

  const sealRun = async <T extends Partial<RunRecord>>(id: string, r: T, ref: string | null): Promise<T> => ({
    ...r,
    ...("input" in r ? { input: { _enc: await seal(ref, r.input, `${id}:input`) } } : {}),
    ...("output" in r ? { output: r.output == null ? null : { _enc: await seal(ref, r.output, `${id}:output`) } } : {}),
  });
  const openRun = async (r: RunRecord, open = opener()): Promise<RunRecord> => ({
    ...r,
    input: isSealed(r.input) ? await open(r.input._enc, `${r.id}:input`) : r.input,
    output: isSealed(r.output) ? await open(r.output._enc, `${r.id}:output`) : r.output,
  });
  const openEvent = async (e: KiporaEvent, open: ReturnType<typeof opener>): Promise<KiporaEvent> => {
    const { _enc, ...clear } = e.payload;
    if (typeof _enc !== "string") return e;
    const secret = await open(_enc, `${e.runId}:${e.seq}`);
    return { ...e, payload: { ...clear, ...(secret as Record<string, unknown>) } };
  };
  /** The raw resourceId never reaches the database: only its opaque reference. */
  const toRef = async (resourceId: string | null | undefined, tenantId: string | null | undefined): Promise<string | null> =>
    !resourceId ? null : subjects && !resourceId.startsWith("sub_") ? subjects.ref(subjectKey(resourceId, tenantId)) : resourceId;

  const wrapped: Store = {
    createRun: async (run) => {
      const ref = subjects ? await toRef(run.resourceId, run.tenantId) : null;
      remember(run.id, ref);
      await inner.createRun(await sealRun(run.id, { ...run, ...(subjects ? { resourceId: ref } : {}) }, ref));
    },
    updateRun: async (id, patch) => {
      const { resourceId: _fixed, ...rest } = patch; // the person of a run never changes
      await inner.updateRun(id, await sealRun(id, rest, await refOfRun(id)));
    },
    getRun: async (id) => {
      const r = await inner.getRun(id);
      return r && openRun(r);
    },
    appendEvent: async (e) => {
      const clear: Record<string, unknown> = {};
      const secret: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(e.payload)) (CLEAR_FIELDS.has(k) ? clear : secret)[k] = v;
      const payload = Object.keys(secret).length ? { ...clear, _enc: await seal(await refOfRun(e.runId), secret, `${e.runId}:${e.seq}`) } : clear;
      return inner.appendEvent({ ...e, payload });
    },
    listEvents: async (runId) => {
      const open = opener();
      return Promise.all((await inner.listEvents(runId)).map((e) => openEvent(e, open)));
    },
  };
  if (inner.acquireRunLock) wrapped.acquireRunLock = (id) => inner.acquireRunLock!(id);
  if (inner.countToolCalls) wrapped.countToolCalls = (tool, since) => inner.countToolCalls!(tool, since);
  if (inner.listRuns) {
    wrapped.listRuns = async (f = {}) => {
      const filter = f.resourceId && subjects ? { ...f, resourceId: (await toRef(f.resourceId, f.tenantId))! } : f;
      const open = opener();
      return Promise.all((await inner.listRuns!(filter)).map((r) => openRun(r, open)));
    };
  }
  if (inner.listDueRuns) wrapped.listDueRuns = async (now, limit) => Promise.all((await inner.listDueRuns!(now, limit)).map((r) => openRun(r)));
  if (inner.costReport) wrapped.costReport = (q) => inner.costReport!(q);
  if (subjects) {
    // Every event carries a random salt inside its encrypted part: once a person is erased, the hashes left in the
    // ledger cannot be used to guess what was written (the salt was erased with the key).
    wrapped.saltEvents = true;
    wrapped.subjectRef = (resourceId, tenantId) => subjects.ref(subjectKey(resourceId, tenantId));
    wrapped.eraseSubject = async (resourceId, tenantId) => {
      const ref = await subjects.ref(subjectKey(resourceId, tenantId));
      for (const [runId, r] of runRefs) if (r === ref) runRefs.delete(runId);
      return { ref, erased: await subjects.erase(ref) };
    };
  }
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
