import type { Metadata } from "next";
import Link from "next/link";
import { confirmEmail } from "@/app/actions/auth";
import { AuthForm } from "@/components/auth-form";
import { Notice } from "@/components/ui";

export const metadata: Metadata = { title: "Confirmar email", robots: { index: false } };

/** From the email: /confirm-email?userId=…&token=… . Confirming is a button, not the page load. */
export default async function ConfirmEmailPage({ searchParams }: PageProps<"/confirm-email">) {
  const { userId, token } = await searchParams;
  if (typeof userId !== "string" || typeof token !== "string") {
    return <Notice kind="error">El enlace está incompleto. Ábrelo desde el correo.</Notice>;
  }
  return (
    <div className="mx-auto max-w-sm">
      <h1 className="mb-6 text-2xl font-bold">Confirmar tu email</h1>
      <AuthForm action={confirmEmail} submit="Confirmar" footer={<Link href="/login" className="text-sm text-brand-700 hover:underline">Ir a entrar</Link>}>
        <input type="hidden" name="userId" value={userId} />
        <input type="hidden" name="token" value={token} />
        <p className="text-sm text-stone-600">Pulsa el botón para confirmar tu dirección de email.</p>
      </AuthForm>
    </div>
  );
}
