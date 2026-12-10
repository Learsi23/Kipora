/**
 * Your own chat window in a web page (Angular, React, Vue, plain JS...), talking to a published agent with a
 * WIDGET key (kpw_..., scope "widget"). That key is public by design: Kipora only accepts it from the web sites
 * it was made for (--origin) and only for its agents, with a message limit per visitor.
 *
 * Never put a server key (runs:write) in a browser: use this, or call Kipora from your own server.
 */
import { KiporaApiError, readSse } from "./index.ts";

export interface WidgetChatOptions {
  /** Where Kipora runs, e.g. "https://kipora.my-company.com". */
  baseUrl: string;
  /** The widget key (from: npx kipora key widget --agent <id> --origin <your site>). */
  widgetKey: string;
  /** Which agent, when the key allows more than one. */
  agent?: string;
  /** To continue a conversation saved before (see `thread`). */
  thread?: string;
  fetch?: typeof fetch;
}

export interface WidgetReply {
  /** "completed" normally; otherwise `text` is a polite message for the visitor. */
  status: string;
  text: string;
}

export class KiporaWidgetChat {
  private readonly base: string;
  private readonly doFetch: typeof fetch;
  /**
   * The conversation, as a token signed by Kipora (a visitor cannot jump into someone else's). Save it
   * (e.g. sessionStorage) to keep the conversation after a page reload.
   */
  thread: string | undefined;

  constructor(private readonly opts: WidgetChatOptions) {
    if (!/^https?:\/\//.test(opts.baseUrl)) throw new Error('baseUrl must start with "http://" or "https://"');
    if (!opts.widgetKey) throw new Error("widgetKey is required");
    this.base = opts.baseUrl.replace(/\/+$/, "");
    this.doFetch = opts.fetch ?? ((...a) => fetch(...a));
    this.thread = opts.thread;
  }

  /**
   * Sends one message. onText gets the answer while it is written; onBusy is called when the agent is
   * looking something up (show "..." ). Throws KiporaApiError: 429 = too many messages, 403 = wrong site/key.
   */
  async send(message: string, o: { onText?: (delta: string) => void; onBusy?: () => void; signal?: AbortSignal } = {}): Promise<WidgetReply> {
    const res = await this.doFetch(this.base + "/widget/chat", {
      method: "POST",
      headers: { authorization: `Bearer ${this.opts.widgetKey}`, "content-type": "application/json" },
      body: JSON.stringify({ message, ...(this.thread ? { thread: this.thread } : {}), ...(this.opts.agent ? { agent: this.opts.agent } : {}) }),
      ...(o.signal ? { signal: o.signal } : {}),
    });
    if (!res.ok || !res.body) {
      const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      throw new KiporaApiError(res.status, body.error ?? "error", body.message ?? `HTTP ${res.status}`);
    }
    for await (const m of readSse(res.body)) {
      const data = JSON.parse(m.data);
      if (m.event === "text") o.onText?.(data.delta);
      else if (m.event === "busy") o.onBusy?.();
      else if (m.event === "done") {
        this.thread = data.thread;
        return { status: data.status, text: data.text };
      } else if (m.event === "error") throw new KiporaApiError(500, data.error ?? "error", data.message ?? "The agent failed");
    }
    throw new KiporaApiError(502, "stream_cut", "The connection ended before the answer");
  }

  /** Starts a new conversation (the next message has no history). */
  reset(): void {
    this.thread = undefined;
  }
}
