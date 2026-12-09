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
  if (!email || !password) return { error: "Escribe tu email y tu contraseña." };

  const result = await callAuth("/api/auth/login", {
    body: { email, password },
    forwardedFor: (await headers()).get("x-forwarded-for"),
  });

  if (!result.ok) {
    switch (result.status) {
      case 401:
        return { error: "Email o contraseña incorrectos." };
      case 403:
        if (result.detail?.includes("locked")) return { error: "Demasiados intentos fallidos. La cuenta está bloqueada unos minutos." };
        if (result.detail?.includes("disabled")) return { error: "Esta cuenta está desactivada." };
        return { error: "Confirma tu email antes de entrar: te enviamos un enlace (en desarrollo, míralo en Mailpit)." };
      case 429:
        return { error: "Demasiados intentos seguidos. Espera un minuto." };
      case 503:
        return { error: "La tienda no responde ahora mismo." };
      default:
        return { error: result.detail ?? "No se pudo iniciar sesión." };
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
    return { error: "Las contraseñas no coinciden." };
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
  return { done: "Listo. Te hemos enviado un correo para confirmar tu dirección." };
}

export async function confirmEmail(_: FormState, form: FormData): Promise<FormState> {
  const result = await api("/api/auth/confirm-email", {
    method: "POST",
    auth: false,
    body: { userId: text(form, "userId"), token: text(form, "token") },
  });
  return result.ok ? { done: "Email confirmado. Ya puedes entrar." } : { error: "El enlace no es válido o ha caducado." };
}

export async function forgotPassword(_: FormState, form: FormData): Promise<FormState> {
  const result = await api("/api/auth/forgot-password", { method: "POST", auth: false, body: { email: text(form, "email") } });
  if (!result.ok && result.status === 429) return { error: result.message };
  return { done: "Si existe una cuenta con ese email, te hemos enviado un enlace para cambiar la contraseña." };
}

export async function resetPassword(_: FormState, form: FormData): Promise<FormState> {
  if (String(form.get("password")) !== String(form.get("confirm"))) {
    return { error: "Las contraseñas no coinciden." };
  }
  const result = await api("/api/auth/reset-password", {
    method: "POST",
    auth: false,
    body: { email: text(form, "email"), token: text(form, "token"), newPassword: String(form.get("password") ?? "") },
  });
  return result.ok ? { done: "Contraseña cambiada. Ya puedes entrar." } : { error: result.message };
}
