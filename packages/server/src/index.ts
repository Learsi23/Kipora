import { serve, type ServerType } from "@hono/node-server";
import { createApi, type ApiOptions } from "./app.ts";

export { createApi, type ApiOptions } from "./app.ts";
export { SCOPES, findApiKey, generateApiKey, hashApiKey, parseApiKeys, type ApiKey, type Scope } from "./auth.ts";

export interface ServeOptions extends ApiOptions {
  /** Default 4320. */
  port?: number;
  /**
   * Default "127.0.0.1": only this machine. To expose it, put it behind a reverse proxy
   * with HTTPS (Caddy, nginx...): API keys must never travel over plain HTTP.
   */
  hostname?: string;
}

/** Starts the API on Node. Returns the server (call .close() to stop it). */
export function startServer(opts: ServeOptions): Promise<ServerType> {
  const app = createApi(opts);
  return new Promise((resolve) => {
    const server = serve({ fetch: app.fetch, port: opts.port ?? 4320, hostname: opts.hostname ?? "127.0.0.1" }, () => resolve(server));
  });
}
