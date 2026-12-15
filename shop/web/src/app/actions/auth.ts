"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { api } from "@/lib/api";
import { REFRESH_COOKIE, callAuth, clearSession, safeNext, writeSession } from "@/lib/auth-cookies";

export interface FormState {
  error?: string;
  done?: string;
}

const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

export async function login(_: FormState, form: FormData): Promise<FormState> {
  const email = text(form, "email");
  const password = String(form.get("password") ?? "");
  if (!email || !password) return { error: "Write your email and your password." };

  const result = await callAuth("/api/auth/login", {
    body: { email, password },
    forwardedFor: (await headers()).get("x-forwarded-for"),
  });

  if (!result.ok) {
    switch (result.status) {
      case 401:
        return { error: "Wrong email or password." };
      case 403:
        if (result.detail?.includes("locked")) return { error: "Too many failed attempts. The account is locked for a few minutes." };
        if (result.detail?.includes("disabled")) return { error: "This account is disabled." };
        return { error: "Confirm your email before signing in: we sent you a link (in development, see it in Mailpit)." };
      case 429:
        return { error: "Too many attempts in a row. Wait a minute." };
      case 503:
        return { error: "The shop is not answering right now." };
      default:
        return { error: result.detail ?? "Could not sign in." };
    }
  }

  writeSession(await cookies(), result);
  const isAdmin = result.auth.user.roles.includes("Admin");
  redirect(safeNext(text(form, "next"), isAdmin ? "/admin" : "/account"));
}

export async function logout() {
  const jar = await cookies();
  const refreshToken = jar.get(REFRESH_COOKIE)?.value;
  if (refreshToken) {
    // Revokes the whole token chain in the API, not only the cookies here.
    await callAuth("/api/auth/logout", { refreshToken });
  }
  clearSession(jar);
  redirect("/");
}

export async function register(_: FormState, form: FormData): Promise<FormState> {
  if (String(form.get("password")) !== String(form.get("confirm"))) {
    return { error: "The passwords do not match." };
  }
  const result = await api("/api/auth/register", {
    method: "POST",
    auth: false,
    body: {
      email: text(form, "email"),
      password: String(form.get("password") ?? ""),
      firstName: text(form, "firstName"),
      lastName: text(form, "lastName"),
    },
  });
  if (!result.ok) return { error: result.message };
  // The API answers the same whether or not the email already had an account.
  return { done: "Done. We have sent you an email to confirm your address." };
}

export async function confirmEmail(_: FormState, form: FormData): Promise<FormState> {
  const result = await api("/api/auth/confirm-email", {
    method: "POST",
    auth: false,
    body: { userId: text(form, "userId"), token: text(form, "token") },
  });
  return result.ok ? { done: "Email confirmed. You can sign in now." } : { error: "The link is not valid or has expired." };
}

export async function forgotPassword(_: FormState, form: FormData): Promise<FormState> {
  const result = await api("/api/auth/forgot-password", { method: "POST", auth: false, body: { email: text(form, "email") } });
  if (!result.ok && result.status === 429) return { error: result.message };
  return { done: "If an account with that email exists, we have sent you a link to change the password." };
}

export async function resetPassword(_: FormState, form: FormData): Promise<FormState> {
  if (String(form.get("password")) !== String(form.get("confirm"))) {
    return { error: "The passwords do not match." };
  }
  const result = await api("/api/auth/reset-password", {
    method: "POST",
    auth: false,
    body: { email: text(form, "email"), token: text(form, "token"), newPassword: String(form.get("password") ?? "") },
  });
  return result.ok ? { done: "Password changed. You can sign in now." } : { error: result.message };
}
