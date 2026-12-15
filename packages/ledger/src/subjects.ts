/**
 * Keys per person ("data subject"), for the GDPR right to erasure on an append-only ledger.
 *
 * The ledger can never delete or change an event. So personal data is encrypted with a key of its own per person,
 * and erasing the person means deleting that key ("crypto-shredding"): the events stay, the chain still verifies,
 * but their personal content can never be read again, by anyone, from any backup.
 *
 * This table is the only thing Kipora ever deletes from: keep it out of long-lived backups (or the erasure
 * is undone by restoring the backup), and remember that each row is useless without the master key.
 */

export interface SubjectKeyRow {
  /** Opaque reference of the person ("sub_..."), never the raw id. "_ref" is the secret used to compute references. */
  ref: string;
  /** The person's key, encrypted with the master key (format of encryptedStore). */
  wrappedKey: string;
  createdAt: string;
}

export interface SubjectKeyStore {
  get(ref: string): Promise<SubjectKeyRow | undefined>;
  /** Inserts the row if there is none; returns the row that is stored (another process may have won the race). */
  create(row: SubjectKeyRow): Promise<SubjectKeyRow>;
  /** Deletes the key for good. Returns whether there was one. */
  delete(ref: string): Promise<boolean>;
}

/** In-memory subject keys: for tests (erasure is only real if the keys live in a database you control). */
export class MemorySubjectKeyStore implements SubjectKeyStore {
  private rows = new Map<string, SubjectKeyRow>();

  async get(ref: string) {
    const r = this.rows.get(ref);
    return r && { ...r };
  }

  async create(row: SubjectKeyRow) {
    if (!this.rows.has(row.ref)) this.rows.set(row.ref, { ...row });
    return { ...this.rows.get(row.ref)! };
  }

  async delete(ref: string) {
    return this.rows.delete(ref);
  }
}

/**
 * The key that identifies a person inside a tenant: "acme/customer-42". Two tenants can use the same customer id
 * without sharing a key (tenant ids cannot contain "/").
 */
export function subjectKey(resourceId: string, tenantId?: string | null): string {
  return tenantId ? `${tenantId}/${resourceId}` : resourceId;
}

/** A value whose personal content was erased. */
export const ERASED = Object.freeze({ _erased: true as const });

export function isErasedValue(v: unknown): boolean {
  return typeof v === "object" && v !== null && (v as { _erased?: unknown })._erased === true;
}
