import { ProviderError } from "./types.ts";

/** POST JSON with the error handling shared by every adapter. */
export async function postJson(
  provider: string,
  url: string,
  body: unknown,
  headers: Record<string, string>,
  signal?: AbortSignal,
): Promise<any> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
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
  return res.json();
}

export function safeParseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // Return it as text: the tool's Zod validation will reject it with a clear message.
    return text;
  }
}
