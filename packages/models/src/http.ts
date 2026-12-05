import { ProviderError } from "./types.ts";

/** POST JSON con manejo de errores común a todos los adaptadores. */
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
    // Red caída, servidor apagado, timeout (AbortSignal)...
    const msg = err instanceof Error ? err.message : String(err);
    throw new ProviderError(`No se pudo contactar con ${provider}: ${msg}`, provider);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    // 4xx (salvo 408 y 429) suele ser un error nuestro: reintentar no sirve.
    const retryable = res.status >= 500 || res.status === 408 || res.status === 429;
    throw new ProviderError(`${provider} respondió ${res.status}: ${text.slice(0, 300)}`, provider, res.status, retryable);
  }
  return res.json();
}

export function safeParseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // Lo devolvemos como texto: la validación Zod de la tool lo rechazará con un mensaje claro.
    return text;
  }
}
