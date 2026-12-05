import { randomBytes, randomUUID } from "node:crypto";
import { GENESIS, computeHash, verifyChain } from "./hash.ts";
import { redact } from "./redact.ts";
import { signHead, type Signer } from "./sign.ts";
import type { EventType, KiporaEvent, Store } from "./types.ts";

export interface VerifyResult {
  ok: boolean;
  events: number;
  /** On failure: the first event that does not add up, and why. */
  brokenAt?: number;
  reason?: string;
  /** Events whose personal content was erased (GDPR): checked as links only. */
  erased?: number;
}

/**
 * The Ledger writes and checks the event chain of every run.
 * It is the only way to write events, so the sequence number, the hash
 * and secret redaction are always applied.
 */
export class Ledger {
  /** Last known event of each run (avoids re-reading the database on every step). */
  private heads = new Map<string, { seq: number; hash: string }>();

  /** onAppend: told about every event right after it is stored (live streaming). Its errors never affect the run. */
  constructor(readonly store: Store, private readonly onAppend?: (event: KiporaEvent) => void) {}

  async append(runId: string, type: EventType, payload: Record<string, unknown> = {}): Promise<KiporaEvent> {
    const head = await this.head(runId);
    const seq = head.seq + 1;
    const at = new Date().toISOString();
    const clean = redact(payload);
    // With per-person keys, a random salt (encrypted with the person's data) keeps erased content unguessable from its hash.
    if (this.store.saltEvents) clean._salt = randomBytes(12).toString("base64url");
    const hash = computeHash({ prevHash: head.hash, runId, seq, type, payload: clean, at });
    const event: KiporaEvent = { id: randomUUID(), runId, seq, type, payload: clean, at, prevHash: head.hash, hash };
    await this.store.appendEvent(event);
    this.heads.set(runId, { seq, hash });
    if (this.onAppend) {
      try {
        this.onAppend(event);
      } catch {
        // A listener (a closed browser tab...) must never break the ledger.
      }
    }
    return event;
  }

  events(runId: string): Promise<KiporaEvent[]> {
    return this.store.listEvents(runId);
  }

  /** Recomputes every hash and checks that each link points to the previous one. */
  async verify(runId: string): Promise<VerifyResult> {
    return verifyChain(await this.store.listEvents(runId), runId);
  }

  /** Last event of the run: { seq, hash } ({ 0, "GENESIS" } if it has none). */
  async headOf(runId: string): Promise<{ seq: number; hash: string }> {
    return this.head(runId);
  }

  /** Signs the current head of the run with a key that is not in the database (appends a "run.signed" event). */
  async sign(runId: string, signer: Signer): Promise<KiporaEvent | undefined> {
    this.forget(runId); // read the real head from the store
    const head = await this.head(runId);
    if (!head.seq) return undefined;
    return this.append(runId, "run.signed", signHead(runId, head, signer));
  }

  /** Forgets a run's cached head (on resume it is read again from the database). */
  forget(runId: string): void {
    this.heads.delete(runId);
  }

  private async head(runId: string): Promise<{ seq: number; hash: string }> {
    const cached = this.heads.get(runId);
    if (cached) return cached;
    const events = await this.store.listEvents(runId);
    const last = events.at(-1);
    const head = last ? { seq: last.seq, hash: last.hash } : { seq: 0, hash: GENESIS };
    this.heads.set(runId, head);
    return head;
  }
}
