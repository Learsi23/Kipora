/**
 * Notifiers: how a human finds out that a run is waiting for them.
 * Kipora calls every notifier after the pause is safely in the ledger; a failing notifier
 * never breaks the run (the failure is recorded as "notification.failed").
 */

export interface ApprovalRequest {
  runId: string;
  agent: string;
  stepKey: string;
  tool: string;
  /** Arguments the model wants to use (already redacted, like in the ledger). */
  args: unknown;
  requestedAt: string;
  /** Set when approval is needed because the run read untrusted content: where it came from. */
  taintedBy?: string;
  /** Link to decide, if the notifier knows the API's public URL. */
  decideUrl?: string;
}

export interface Notifier {
  /** Short name recorded in the ledger ("slack", "webhook", "console"...). */
  name: string;
  approvalRequested(req: ApprovalRequest): Promise<void>;
}

/** Writes the request to the console. Handy in development. */
export function consoleNotifier(): Notifier {
  return {
    name: "console",
    async approvalRequested(req) {
      console.log(`[kipora] Approval needed: run ${req.runId} wants "${req.tool}" ${JSON.stringify(req.args)}` +
        (req.taintedBy ? ` (after reading untrusted content from "${req.taintedBy}")` : "") +
        (req.decideUrl ? ` → ${req.decideUrl}` : ""));
    },
  };
}

export interface WebhookNotifierOptions {
  url: string;
  /** "json" (default): the ApprovalRequest as JSON. "slack": a Slack incoming-webhook message ({ text }). */
  format?: "json" | "slack";
  headers?: Record<string, string>;
  /** Public base URL of the Kipora HTTP API, to include a link to decide. */
  apiBaseUrl?: string;
  name?: string;
  timeoutMs?: number;
}

/**
 * POSTs each approval request to a URL: Slack, Teams, n8n, Make, Zapier, your own backend...
 * Email or WhatsApp go through one of those (for example an n8n flow that sends the email).
 */
export function webhookNotifier(opts: WebhookNotifierOptions): Notifier {
  const format = opts.format ?? "json";
  return {
    name: opts.name ?? (format === "slack" ? "slack" : "webhook"),
    async approvalRequested(req) {
      const full = opts.apiBaseUrl
        ? { ...req, decideUrl: `${opts.apiBaseUrl.replace(/\/+$/, "")}/runs/${encodeURIComponent(req.runId)}/approvals/${encodeURIComponent(req.stepKey)}` }
        : req;
      const body = format === "slack"
        ? { text: `:raised_hand: *Approval needed* · agent \`${req.agent}\` wants to run \`${req.tool}\`\n` +
            "```" + JSON.stringify(req.args, null, 2) + "```\n" +
            (req.taintedBy ? `:warning: The run read untrusted content from \`${req.taintedBy}\` first.\n` : "") +
            `Run \`${req.runId}\` · step \`${req.stepKey}\`` + (full.decideUrl ? `\nDecide: POST ${full.decideUrl}` : "") }
        : full;
      const res = await fetch(opts.url, {
        method: "POST",
        headers: { "content-type": "application/json", ...opts.headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
      });
      if (!res.ok) throw new Error(`webhook returned ${res.status}`);
    },
  };
}
