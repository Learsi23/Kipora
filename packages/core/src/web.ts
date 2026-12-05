import { z } from "zod";
import { tool, type Tool } from "./tool.ts";
import { BlockedRequestError, safeFetch, type SafeFetchOptions } from "./net.ts";

export interface WebFetchToolOptions extends Omit<SafeFetchOptions, "method" | "headers" | "body"> {
  /** Default "fetch_url". */
  name?: string;
  description?: string;
  /** Characters of text returned to the model. Default 20000. */
  maxChars?: number;
}

/**
 * A ready-made tool that reads a web page with safeFetch (anti-SSRF).
 * Its result is "untrusted": the run is tainted after reading it.
 */
export function webFetchTool(opts: WebFetchToolOptions = {}): Tool<{ url: string }, string> {
  const { name = "fetch_url", description, maxChars = 20_000, ...fetchOpts } = opts;
  const hosts = fetchOpts.allowHosts?.length ? ` Only these hosts: ${fetchOpts.allowHosts.join(", ")}.` : "";
  return tool({
    name,
    description: description ?? `Reads a public web page and returns its text.${hosts}`,
    input: z.object({ url: z.string().describe("Full URL, for example https://example.com/page") }),
    effect: "read",
    trust: "untrusted",
    run: async ({ url }) => {
      try {
        const res = await safeFetch(url, fetchOpts);
        const text = htmlToText(res.body);
        const cut = text.length > maxChars || res.truncated;
        return `HTTP ${res.status} ${res.url}\n\n${text.slice(0, maxChars)}${cut ? "\n[...cut]" : ""}`;
      } catch (err) {
        if (err instanceof BlockedRequestError) return `Not allowed: ${err.message}`;
        throw err;
      }
    },
  });
}

/** Very small HTML → text: drops scripts, styles and tags, keeps the readable text. */
export function htmlToText(html: string): string {
  if (!/<[a-z!/]/i.test(html)) return html.trim();
  return html
    .replace(/<(script|style|noscript|template)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}
