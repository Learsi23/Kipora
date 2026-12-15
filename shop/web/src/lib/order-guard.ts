/**
 * A check in code on what the support agent says about orders, because an instruction is not
 * a guarantee: a small model has answered with a made-up order (items and total taken from
 * earlier messages) without calling find_order at all.
 *
 * The rule: the chat may only show details of an order that the shop returned through
 * find_order in this same conversation. Anything else is replaced by a fixed answer.
 */

/** Order numbers are 6 to 8 digits (100000 to 99999999). */
const ORDER_NUMBER = /\b[1-9]\d{5,7}\b/g;

/** Words that only appear when an answer gives order details: money, status, items, tracking. */
const ORDER_FACTS = new RegExp(
  [
    String.raw`\d+(?:[.,]\d{1,2})?\s*(?:kr|sek|€)`,
    String.raw`\b(?:kr|sek)\b`,
    "pagad|enviad|entregad|cancelad|pendiente de pago|seguimiento|contiene|productos?",
    "paid|shipped|delivered|cancell?ed|tracking|contains|items?",
    "betald|skickad|levererad|avbruten|spårning|innehåller",
  ].join("|"),
  "i",
);

export const ORDER_NOT_VERIFIED =
  "I cannot give you details of that order: I cannot find one with that number and that email. " +
  "Check the number and write the exact email you used for the purchase.";

/** What the shop confirmed, per chat conversation. Kept in memory: after a restart the customer simply asks again. */
const verified = new Map<string, Set<number>>();
const MAX_THREADS = 10_000;

/** One run of the agent: collects find_order results, then judges the final answer. */
export class OrderGuard {
  private looked = false;
  private found = false;

  constructor(private readonly thread: string) {}

  /** Feed every ledger event of the run. */
  onEvent(event: string, data: Record<string, unknown>): void {
    if (data.tool !== "find_order") return;
    if (event === "tool.called") this.looked = true;
    if (event !== "tool.completed" || typeof data.content !== "string") return;
    try {
      const result = JSON.parse(data.content) as { number?: unknown };
      if (typeof result.number === "number") {
        this.found = true;
        this.remember(result.number);
      }
    } catch {
      // Not JSON: not an order.
    }
  }

  /** True once the answer may be about an order: from then on, hold the text until it is checked. */
  shouldHold(textSoFar: string): boolean {
    ORDER_NUMBER.lastIndex = 0;
    // A small model sometimes writes its tool call as text ({"name": "find_order", ...}): never show that either.
    return this.looked || ORDER_NUMBER.test(textSoFar) || /\{\s*"name"\s*:|_call/.test(textSoFar);
  }

  /** The answer the customer may see. */
  check(answer: string): string {
    if (!ORDER_FACTS.test(answer)) return answer;
    const known = verified.get(this.thread) ?? new Set<number>();
    const mentioned = [...answer.matchAll(ORDER_NUMBER)].map((m) => Number(m[0]));
    const unknownOrder = mentioned.some((n) => !known.has(n));
    const lookupFailed = this.looked && !this.found && mentioned.length === 0;
    return unknownOrder || lookupFailed ? ORDER_NOT_VERIFIED : answer;
  }

  private remember(number: number): void {
    if (!verified.has(this.thread) && verified.size >= MAX_THREADS) {
      verified.delete(verified.keys().next().value!);
    }
    const set = verified.get(this.thread) ?? new Set<number>();
    set.add(number);
    verified.set(this.thread, set);
  }
}
