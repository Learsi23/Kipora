/**
 * The session lives in three HttpOnly cookies that JavaScript in the page cannot read:
 *
 *   tz_at    the API's access token (15 minutes)
 *   tz_rt    the API's refresh token (14 days, rotated on every use)
 *   tz_user  who is signed in, for the header; never trusted for permissions
 *
 * The browser never sees a token in a response body, so an XSS bug cannot steal one.
 * Used by proxy.ts and by Server Actions, so it does not import next/headers.
 */

export const ACCESS_COOKIE = "tz_at";
export const REFRESH_COOKIE = "tz_rt";
export const USER_COOKIE = "tz_user";

const API_URL = (process.env.TIENDAZA_API_URL ?? "http://localhost:5290").replace(/\/+$/, "");
const TENANT = process.env.TIENDAZA_TENANT ?? "default";
const SECURE = process.env.NODE_ENV === "production";

export interface ApiUser {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  fullName: string;
  emailConfirmed: boolean;
  roles: string[];
}

export interface AuthResponse {
  accessToken: string;
  expiresInSeconds: number;
  user: ApiUser;
}

export interface SessionUser {
  email: string;
  name: string;
  roles: string[];
}

export type AuthCallResult =
  | { ok: true; auth: AuthResponse; refreshToken: string; refreshExpires: Date }
  | { ok: false; status: number; detail?: string };

/** Anything with a Next.js cookie set(): cookies() in an action, or response.cookies in the proxy. */
interface CookieJar {
  set(name: string, value: string, options: Record<string, unknown>): unknown;
}

const base = { httpOnly: true, secure: SECURE, sameSite: "lax", path: "/" } as const;

export function writeSession(jar: CookieJar, result: Extract<AuthCallResult, { ok: true }>) {
  // A little before the API's own expiry, so a token is never sent just as it runs out.
  jar.set(ACCESS_COOKIE, result.auth.accessToken, { ...base, maxAge: Math.max(result.auth.expiresInSeconds - 30, 30) });
  jar.set(REFRESH_COOKIE, result.refreshToken, { ...base, expires: result.refreshExpires });
  jar.set(USER_COOKIE, JSON.stringify(toSessionUser(result.auth.user)), { ...base, expires: result.refreshExpires });
}

export function clearSession(jar: CookieJar) {
  for (const name of [ACCESS_COOKIE, REFRESH_COOKIE, USER_COOKIE]) {
    jar.set(name, "", { ...base, maxAge: 0 });
  }
}

export function toSessionUser(user: ApiUser): SessionUser {
  return { email: user.email, name: user.firstName || user.email, roles: user.roles };
}

/**
 * Calls one of the API's auth endpoints. The API sets its refresh token as a cookie for
 * itself (path /api/auth); this server reads it from Set-Cookie and keeps it in tz_rt.
 */
export async function callAuth(
  path: "/api/auth/login" | "/api/auth/refresh-token" | "/api/auth/logout",
  opts: { body?: unknown; refreshToken?: string; forwardedFor?: string | null },
): Promise<AuthCallResult> {
  const headers: Record<string, string> = { "X-Tenant": TENANT, Accept: "application/json" };
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (opts.refreshToken) headers.Cookie = `refresh_token=${opts.refreshToken}`;
  if (opts.forwardedFor) headers["X-Forwarded-For"] = opts.forwardedFor;

  let res: Response;
  try {
    res = await fetch(API_URL + path, {
      method: "POST",
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      cache: "no-store",
    });
  } catch {
    return { ok: false, status: 503 };
  }

  if (!res.ok) {
    const problem = (await res.json().catch(() => ({}))) as { detail?: string; title?: string };
    return { ok: false, status: res.status, detail: problem.detail ?? problem.title };
  }
  if (path === "/api/auth/logout") {
    return { ok: false, status: res.status };
  }

  const auth = (await res.json()) as AuthResponse;
  const cookie = res.headers.getSetCookie().find((c) => c.startsWith("refresh_token="));
  const refreshToken = cookie?.slice("refresh_token=".length).split(";")[0];
  if (!refreshToken) {
    return { ok: false, status: 502 };
  }
  const expires = /expires=([^;]+)/i.exec(cookie!)?.[1];
  const refreshExpires = expires ? new Date(expires) : new Date(Date.now() + 14 * 24 * 3600 * 1000);
  return { ok: true, auth, refreshToken, refreshExpires };
}

/**
 * The API rotates refresh tokens and treats a second use of the same one as theft, revoking
 * the whole chain. A page often fires several requests at once (navigation plus prefetches),
 * so concurrent refreshes with the same token share one call to the API.
 */
const inFlight = new Map<string, Promise<AuthCallResult>>();

export function refreshOnce(refreshToken: string, forwardedFor: string | null): Promise<AuthCallResult> {
  const pending = inFlight.get(refreshToken);
  if (pending) return pending;
  const call = callAuth("/api/auth/refresh-token", { refreshToken, forwardedFor });
  inFlight.set(refreshToken, call);
  // Kept for a moment after it resolves: requests that started with the old cookie still get the new tokens.
  call.finally(() => setTimeout(() => inFlight.delete(refreshToken), 30_000));
  return call;
}

/** Only local paths: "?next=https://evil.example" must not send anyone away after logging in. */
export function safeNext(next: string | null | undefined, fallback = "/"): string {
  return next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : fallback;
}
