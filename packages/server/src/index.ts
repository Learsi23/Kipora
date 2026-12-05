import { serve, type ServerType } from "@hono/node-server";
import { createApi, type ApiOptions } from "./app.ts";

export { createApi, type ApiOptions } from "./app.ts";
export { SCOPES, DEFAULT_SCOPES, findApiKey, generateApiKey, hashApiKey, parseApiKeys, type ApiKey, type Scope } from "./auth.ts";

export interface ServeOptions extends ApiOptions {
  /** Default 4320. */
  port?: number;
  /**
   * Default "127.0.0.1": only this machine. To expose it, put it behind a reverse proxy
   * with HTTPS (Caddy, nginx...): API keys must never travel over plain HTTP.
   */
  hostname?: string;
  /**
   * Wakes waiting workflows (sleeps, signal timeouts) every intervalMs. Default: on, every 5 s,
   * if the store supports it. Several servers can run it at once: each run has a lock.
   */
  scheduler?: false | { intervalMs?: number };
}

/** Starts the API on Node. Returns the server (call .close() to stop it; the scheduler stops with it). */
export function startServer(opts: ServeOptions): Promise<ServerType> {
  const app = createApi(opts);
  const scheduler = opts.scheduler !== false && opts.kipora.store.listDueRuns
    ? opts.kipora.startScheduler({ intervalMs: opts.scheduler?.intervalMs, onError: opts.onError })
    : undefined;
  return new Promise((resolve) => {
    const server = serve({ fetch: app.fetch, port: opts.port ?? 4320, hostname: opts.hostname ?? "127.0.0.1" }, () => resolve(server));
    server.on("close", () => scheduler?.stop());
  });
}
