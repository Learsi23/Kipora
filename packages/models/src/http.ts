import { ProviderError } from "./types.ts";

/** POST JSON with the error handling shared by every adapter. */
export async function postJson(
  provider: string,
  url: string,
  body: unknown,
  headers: Record<string, string>,
  signal?: AbortSignal,
): Promise<any> {
  const res = await send(provider, url, body, headers, signal, "application/json");
  return res.json();
}

/**
 * POST JSON and read the answer as Server-Sent Events (streaming): calls onEvent(event, data) for every message.
 * Same error handling as postJson.
 */
export async function postStream(
  provider: string,
  url: string,
  body: unknown,
  headers: Record<string, string>,
  signal: AbortSignal | undefined,
  onEvent: (event: string | undefined, data: string) => void,
): Promise<void> {
  const res = await send(provider, url, body, headers, signal, "text/event-stream");
  if (!res.body) throw new ProviderError(`${provider} returned an empty stream`, provider);
  try {
    for await (const msg of readSse(res.body)) onEvent(msg.event, msg.data);
  } catch (err) {
    if (err instanceof ProviderError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new ProviderError(`${provider}: the stream was cut: ${msg}`, provider);
  }
}

async function send(
  provider: string, url: string, body: unknown, headers: Record<string, string>, signal: AbortSignal | undefined, accept: string,
): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept, ...headers },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    // Network down, server off, timeout (AbortSignal)...
    const msg = err instanceof Error ? err.message : String(err);
    throw new ProviderError(`Could not reach ${provider}: ${msg}`, provider);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    // 4xx (except 408 and 429) is usually our own mistake: retrying will not help.
    const retryable = res.status >= 500 || res.status === 408 || res.status === 429;
    throw new ProviderError(`${provider} returned ${res.status}: ${text.slice(0, 300)}`, provider, res.status, retryable);
  }
  return res;
}

const NL = String.fromCharCode(10);

/** Parses one SSE message block ("event: x" / "data: y" lines). */
function parseSseBlock(block: string): { event?: string; data: string } | undefined {
  let event: string | undefined;
  const data: string[] = [];
  for (const line of block.split(NL)) {
    if (line.startsWith(":")) continue; // comment / keep-alive
    const i = line.indexOf(":");
    const field = i === -1 ? line : line.slice(0, i);
    const value = i === -1 ? "" : line.slice(i + 1).replace(/^ /, "");
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
  }
  return data.length ? { event, data: data.join(NL) } : undefined;
}

/** Parses a Server-Sent Events body into { event, data } messages. */
export async function* readSse(body: AsyncIterable<Uint8Array>): AsyncGenerator<{ event?: string; data: string }> {
  const decoder = new TextDecoder();
  let buffer = "";
  let pendingCR = false; // a "\r" at the end of a piece may be the first half of "\r\n"
  for await (const chunk of body) {
    let text: string = (pendingCR ? "\r" : "") + decoder.decode(chunk, { stream: true });
    pendingCR = text.endsWith("\r");
    if (pendingCR) text = text.slice(0, -1);
    buffer += text.replace(/\r\n?/g, NL);
    let end: number;
    while ((end = buffer.indexOf(NL + NL)) !== -1) {
      const msg = parseSseBlock(buffer.slice(0, end));
      buffer = buffer.slice(end + 2);
      if (msg) yield msg;
    }
  }
  const last = parseSseBlock(buffer + decoder.decode().replace(/\r\n?/g, NL));
  if (last) yield last;
}

export function safeParseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // Return it as text: the tool's Zod validation will reject it with a clear message.
    return text;
  }
}
