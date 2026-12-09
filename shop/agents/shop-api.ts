/**
 * How the agents talk to the shop: only through its HTTP API, with the API key an admin
 * created under /admin/api-keys. The key's scopes decide what the agents can do: the API
 * says no to anything else, whatever a model asks for.
 */
import { createHash } from "node:crypto";

export type ShopApi = (path: string, init?: { method?: string; body?: unknown; idempotencyKey?: string; asCustomer?: boolean }) => Promise<any>;

export function shopApi(baseUrl: string, apiKey: string, tenant = "default"): ShopApi {
  return async (path, init = {}) => {
    const res = await fetch(baseUrl + path, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers: {
        "content-type": "application/json",
        "x-tenant": tenant,
        // Customer-facing lookups go out WITHOUT the key: the support agent gets exactly
        // what the website would show a customer, never the back office.
        ...(init.asCustomer ? {} : { "x-api-key": apiKey }),
        ...(init.idempotencyKey ? { "idempotency-key": init.idempotencyKey } : {}),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 204) return { ok: true };
    // Say exactly what is wrong: given a bare "Unauthorized", a model makes up a reason ("that date is in the future").
    if ((res.status === 401 || res.status === 403) && !init.asCustomer) {
      return { error: `The shop refused the agents' API key (${res.status}). This is a setup problem, not a problem with the dates or data: ` +
        "tell the staff member that SHOP_API_KEY in agents/.env is missing or lacks a permission (run connect-shop.ps1)." };
    }
    const data = await res.json().catch(() => ({}));
    // The shop's errors (ProblemDetails) go back to the model as text it can explain.
    return res.ok ? data : { error: data.detail ?? data.title ?? `The shop answered ${res.status}` };
  };
}

/**
 * Kipora gives every tool call a stable idempotency key ("run_x:tool:3:0"). The shop
 * accepts 16-64 letters, digits, '-' and '_', so it is hashed into that shape.
 * Same call retried = same key = the shop does it once.
 */
export function shopKey(kiporaKey: string): string {
  return "kp-" + createHash("sha256").update(kiporaKey).digest("hex").slice(0, 40);
}
