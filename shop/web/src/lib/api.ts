import "server-only";
import { cookies, headers } from "next/headers";
import { config } from "./config";
import { ACCESS_COOKIE } from "./auth-cookies";

export type ApiResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; message: string; fieldErrors?: Record<string, string[]> };

interface ApiOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  /** A file upload (multipart): the browser's form, passed on as is. */
  form?: FormData;
  /** false for the public catalogue: the API only caches anonymous requests. */
  auth?: boolean;
  idempotencyKey?: string;
}

/**
 * Every call from this server to the Tiendaza API goes through here: the tenant header,
 * the signed-in user's token (from the HttpOnly cookie) and the visitor's address, so
 * the API's per-address rate limits count visitors and not this server.
 */
export async function api<T>(path: string, opts: ApiOptions = {}): Promise<ApiResult<T>> {
  const h: Record<string, string> = { "X-Tenant": config.tenant, Accept: "application/json" };
  if (opts.body !== undefined && !opts.form) h["Content-Type"] = "application/json";
  if (opts.idempotencyKey) h["Idempotency-Key"] = opts.idempotencyKey;

  if (opts.auth !== false) {
    const token = (await cookies()).get(ACCESS_COOKIE)?.value;
    if (token) h.Authorization = `Bearer ${token}`;
  }

  // Only set by a proxy in front of this server (nginx, a load balancer); never invented here.
  const forwardedFor = (await headers()).get("x-forwarded-for");
  if (forwardedFor) h["X-Forwarded-For"] = forwardedFor.split(",").pop()!.trim();

  let res: Response;
  try {
    res = await fetch(config.apiUrl + path, {
      method: opts.method ?? "GET",
      headers: h,
      body: opts.form ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body)),
      cache: "no-store",
    });
  } catch {
    return { ok: false, status: 503, message: "La tienda no responde ahora mismo. Inténtalo en un momento." };
  }

  const text = await res.text();
  const json = text ? safeParse(text) : undefined;
  if (res.ok) {
    return { ok: true, status: res.status, data: json as T };
  }

  const problem = (json ?? {}) as { title?: string; detail?: string; errors?: Record<string, string[]> };
  return { ok: false, status: res.status, message: messageFor(res.status, problem), fieldErrors: problem.errors };
}

function messageFor(status: number, p: { title?: string; detail?: string; errors?: Record<string, string[]> }): string {
  if (status === 401) return "Tu sesión ha caducado. Vuelve a iniciar sesión.";
  if (status === 403) return p.detail ?? "No tienes permiso para hacer esto.";
  if (status === 429) return "Demasiadas peticiones seguidas. Espera un minuto y vuelve a intentarlo.";
  if (status >= 500) return "Algo ha fallado en la tienda. Inténtalo de nuevo.";
  if (p.errors) return Object.values(p.errors).flat().join(" ");
  return p.detail ?? p.title ?? "No se pudo completar la acción.";
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
