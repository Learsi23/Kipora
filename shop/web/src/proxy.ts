import { NextResponse, type NextRequest } from "next/server";
import {
  ACCESS_COOKIE,
  REFRESH_COOKIE,
  USER_COOKIE,
  clearSession,
  refreshOnce,
  toSessionUser,
  writeSession,
} from "@/lib/auth-cookies";

/**
 * Runs before every page and Server Action. Its one job: when the 15-minute access token has
 * expired but the refresh token is still there, get new tokens before the page renders, so
 * pages and actions always find a valid tz_at. Permissions are not decided here: the admin
 * layout asks the API who the user is, and the API checks every call again.
 */
export async function proxy(request: NextRequest) {
  const access = request.cookies.get(ACCESS_COOKIE)?.value;
  const refresh = request.cookies.get(REFRESH_COOKIE)?.value;

  if (request.nextUrl.pathname.startsWith("/admin") && !refresh) {
    const login = new URL("/login", request.url);
    login.searchParams.set("next", request.nextUrl.pathname);
    return NextResponse.redirect(login);
  }

  if (access || !refresh) {
    return NextResponse.next();
  }

  const result = await refreshOnce(refresh, request.headers.get("x-forwarded-for"));

  if (result.ok) {
    // The new tokens must be visible to this very request, not only to the next one.
    const cookies = new Map(request.cookies.getAll().map((c) => [c.name, c.value]));
    cookies.set(ACCESS_COOKIE, result.auth.accessToken);
    cookies.set(REFRESH_COOKIE, result.refreshToken);
    cookies.set(USER_COOKIE, JSON.stringify(toSessionUser(result.auth.user)));
    const response = NextResponse.next({ request: { headers: withCookies(request.headers, cookies) } });
    writeSession(response.cookies, result);
    return response;
  }

  if (result.status === 400 || result.status === 401 || result.status === 403) {
    // The refresh token was revoked or expired: the visitor is simply signed out.
    const cookies = new Map(request.cookies.getAll().map((c) => [c.name, c.value]));
    [ACCESS_COOKIE, REFRESH_COOKIE, USER_COOKIE].forEach((name) => cookies.delete(name));
    const response = NextResponse.next({ request: { headers: withCookies(request.headers, cookies) } });
    clearSession(response.cookies);
    return response;
  }

  // The API is down or busy: keep the cookies and let the page show its own error.
  return NextResponse.next();
}

function withCookies(original: Headers, cookies: Map<string, string>): Headers {
  const headers = new Headers(original);
  headers.set("cookie", [...cookies].map(([name, value]) => `${name}=${value}`).join("; "));
  return headers;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
