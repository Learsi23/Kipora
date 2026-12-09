import type { Metadata } from "next";
import { forgotPassword } from "@/app/actions/auth";
import { AuthForm, Input } from "@/components/auth-form";

export const metadata: Metadata = { title: "Recuperar contraseña" };

export default function ForgotPasswordPage() {
  return (
    <div className="mx-auto max-w-sm">
      <h1 className="mb-6 text-2xl font-bold">Recuperar la contraseña</h1>
      <AuthForm action={forgotPassword} submit="Enviar enlace">
        <Input name="email" label="Email de tu cuenta" type="email" autoComplete="email" />
      </AuthForm>
    </div>
  );
}
