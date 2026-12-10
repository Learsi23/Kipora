import { serve, type ServerType } from "@hono/node-server";
import { createApi, type ApiOptions } from "./app.ts";

export { createApi, HttpError, type ApiOptions, type ApiEnv } from "./app.ts";
export { SCOPES, DEFAULT_SCOPES, findApiKey, generateApiKey, hashApiKey, parseApiKeys, type ApiKey, type Scope } from "./auth.ts";
export { RateLimiter, parseLimit, type Limit } from "./ratelimit.ts";
export { WIDGET_JS } from "./widget.ts";
export { telegramChannel, whatsappChannel, slackChannel, emailChannel, splitText, ChannelAuthError, DEFAULT_TEXTS, type Channel, type ChannelReceive, type ChannelTexts, type InboundMessage, type InboundEmail, type OutboundEmail } from "./channels.ts";

export interface ServeOptions extends ApiOptions {
  /** Default 4320. 0 = any free port (tests). */
  port?: number;
  /**
   * Default "127.0.0.1": only this machine. In a container use "0.0.0.0", and put it behind a reverse proxy
   * with HTTPS (Caddy, nginx...): API keys must never travel over plain HTTP.
   */
  hostname?: string;
  /**
   * Wakes waiting workflows (sleeps, signal timeouts) every intervalMs. Default: on, every 5 s,
   * if the store supports it. Several servers can run it at once: each run has a lock.
   */
  scheduler?: false | { intervalMs?: number };
  /**
   * Orderly stop on SIGTERM / SIGINT (docker stop, Ctrl+C, a deploy): GET /ready starts answering 503, no new
   * connections are accepted, requests in progress (runs) get up to timeoutMs to finish, then onClose runs
   * (close the database, flush traces) and the process exits. A run cut off by the timeout is not lost: it stays
   * "running" in the ledger and resume() continues it. Default: off (tests, embedding in your own server).
   */
  shutdown?: { timeoutMs?: number; onClose?: () => Promise<void> | void; exit?: boolean };
}

export interface KiporaServer {
  server: ServerType;
  /** The port it listens on (useful with port 0). */
  port: number;
  /** Starts the orderly stop described in ServeOptions.shutdown (also callable by hand). */
  shutdown(): Promise<void>;
}

/** Starts the API on Node. Returns the server (call .close() to stop it; the scheduler stops with it). */
export function startServer(opts: ServeOptions): Promise<ServerType & { kipora?: KiporaServer }> {
  let draining = false;
  const app = createApi({ ...opts, draining: () => draining || (opts.draining?.() ?? false) });
  const scheduler = opts.scheduler !== false && opts.kipora.store.listDueRuns
    ? opts.kipora.startScheduler({ intervalMs: opts.scheduler?.intervalMs, onError: opts.onError })
    : undefined;
  return new Promise((resolve, reject) => {
    const server = serve({ fetch: app.fetch, port: opts.port ?? 4320, hostname: opts.hostname ?? "127.0.0.1" }, (info) => {
      const handle: KiporaServer = { server, port: info.port, shutdown };
      resolve(Object.assign(server, { kipora: handle }));
    });
    // A port already in use (EADDRINUSE) rejects instead of crashing the process.
    server.once("error", (err) => {
      scheduler?.stop();
      reject(err);
    });
    server.on("close", () => scheduler?.stop());

    let stopping: Promise<void> | undefined;
    function shutdown(): Promise<void> {
      stopping ??= (async () => {
        draining = true;
        scheduler?.stop();
        const timeoutMs = opts.shutdown?.timeoutMs ?? 30_000;
        const closed = new Promise<void>((r) => server.close(() => r()));
        // Idle keep-alive connections would hold close() open: drop them now; busy ones get the timeout.
        (server as { closeIdleConnections?: () => void }).closeIdleConnections?.();
        const timer = new Promise<"timeout">((r) => setTimeout(() => r("timeout"), timeoutMs).unref());
        if ((await Promise.race([closed, timer])) === "timeout") {
          (opts.onError ?? console.error)(new Error(`Shutdown: requests still running after ${timeoutMs} ms were cut off (their runs can be resumed)`));
          (server as { closeAllConnections?: () => void }).closeAllConnections?.();
        }
        await opts.shutdown?.onClose?.();
      })();
      return stopping;
    }

    if (opts.shutdown) {
      const onSignal = (signal: string) => {
        console.log(`${signal}: stopping Kipora (finishing requests in progress)...`);
        shutdown().then(
          () => opts.shutdown!.exit !== false && process.exit(0),
          (err) => {
            (opts.onError ?? console.error)(err);
            if (opts.shutdown!.exit !== false) process.exit(1);
          },
        );
      };
      process.once("SIGTERM", onSignal);
      process.once("SIGINT", onSignal);
    }
  });
}
