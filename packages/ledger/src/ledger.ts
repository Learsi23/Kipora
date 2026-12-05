import { randomUUID } from "node:crypto";
import { GENESIS, computeHash } from "./hash.ts";
import { redact } from "./redact.ts";
import type { EventType, KiporaEvent, Store } from "./types.ts";

export interface VerifyResult {
  ok: boolean;
  events: number;
  /** Si falla: el primer evento que no cuadra y por qué. */
  brokenAt?: number;
  reason?: string;
}

/**
 * El Ledger escribe y comprueba la cadena de eventos de cada run.
 * Es la única puerta para escribir eventos: así siempre se calculan
 * el número de orden, el hash y la redacción de secretos.
 */
export class Ledger {
  /** Último evento conocido de cada run (evita releer la base de datos en cada paso). */
  private heads = new Map<string, { seq: number; hash: string }>();

  constructor(readonly store: Store) {}

  async append(runId: string, type: EventType, payload: Record<string, unknown> = {}): Promise<KiporaEvent> {
    const head = await this.head(runId);
    const seq = head.seq + 1;
    const at = new Date().toISOString();
    const clean = redact(payload);
    const hash = computeHash({ prevHash: head.hash, runId, seq, type, payload: clean, at });
    const event: KiporaEvent = { id: randomUUID(), runId, seq, type, payload: clean, at, prevHash: head.hash, hash };
    await this.store.appendEvent(event);
    this.heads.set(runId, { seq, hash });
    return event;
  }

  events(runId: string): Promise<KiporaEvent[]> {
    return this.store.listEvents(runId);
  }

  /** Recalcula todos los hashes y comprueba que cada eslabón apunta al anterior. */
  async verify(runId: string): Promise<VerifyResult> {
    const events = await this.store.listEvents(runId);
    let prev = GENESIS;
    for (const [i, e] of events.entries()) {
      if (e.seq !== i + 1) return { ok: false, events: events.length, brokenAt: e.seq, reason: "falta un evento o el orden no es correcto" };
      if (e.prevHash !== prev) return { ok: false, events: events.length, brokenAt: e.seq, reason: "prevHash no coincide con el evento anterior" };
      const expected = computeHash({ prevHash: e.prevHash, runId: e.runId, seq: e.seq, type: e.type, payload: e.payload, at: e.at });
      if (expected !== e.hash) return { ok: false, events: events.length, brokenAt: e.seq, reason: "el contenido del evento fue modificado" };
      prev = e.hash;
    }
    return { ok: true, events: events.length };
  }

  /** Olvida la caché de un run (al reanudar se vuelve a leer de la base de datos). */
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
