import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { api } from "./api";
import { REFRESH_COOKIE, USER_COOKIE, type ApiUser, type SessionUser } from "./auth-cookies";

/** Who is signed in, for showing a name in the header. Not proof of anything: see requireAdmin. */
export async function getSessionUser(): Promise<SessionUser | null> {
  const jar = await cookies();
  if (!jar.get(REFRESH_COOKIE)) return null;
  const raw = jar.get(USER_COOKIE)?.value;
  if (!raw) return null;
  try {
    return JSON.parse(raw) as SessionUser;
  } catch {
    return null;
  }
}

/** Asks the API, which checks the signed token. A hand-edited tz_user cookie gets nobody in. */
export async function getVerifiedUser(): Promise<ApiUser | null> {
  const me = await api<ApiUser>("/api/auth/me");
  return me.ok ? me.data : null;
}

export async function requireAdmin(path: string): Promise<ApiUser> {
  const user = await getVerifiedUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(path)}`);
  if (!user.roles.includes("Admin")) redirect("/");
  return user;
}
