import type { Metadata } from "next";
import Link from "next/link";
import { resetPassword } from "@/app/actions/auth";
import { AuthForm, Input } from "@/components/auth-form";
import { Notice } from "@/components/ui";

export const metadata: Metadata = { title: "Nueva contraseña", robots: { index: false } };

/** From the email: /reset-password?email=…&token=… */
export default async function ResetPasswordPage({ searchParams }: PageProps<"/reset-password">) {
  const { email, token } = await searchParams;
  if (typeof email !== "string" || typeof token !== "string") {
    return <Notice kind="error">El enlace está incompleto. Ábrelo desde el correo.</Notice>;
  }
  return (
    <div className="mx-auto max-w-sm">
      <h1 className="mb-6 text-2xl font-bold">Nueva contraseña</h1>
      <AuthForm action={resetPassword} submit="Guardar" footer={<Link href="/login" className="text-sm text-brand-700 hover:underline">Ir a entrar</Link>}>
        <input type="hidden" name="email" value={email} />
        <input type="hidden" name="token" value={token} />
        <Input name="password" label="Nueva contraseña (mínimo 10 caracteres, con mayúscula, minúscula y número)" type="password" autoComplete="new-password" minLength={10} />
        <Input name="confirm" label="Repítela" type="password" autoComplete="new-password" minLength={10} />
      </AuthForm>
    </div>
  );
}
