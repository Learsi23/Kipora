import type { Metadata } from "next";
import Link from "next/link";
import { register } from "@/app/actions/auth";
import { AuthForm, Input } from "@/components/auth-form";

export const metadata: Metadata = { title: "Crear cuenta" };

export default function RegisterPage() {
  return (
    <div className="mx-auto max-w-sm">
      <h1 className="mb-6 text-2xl font-bold">Crear una cuenta</h1>
      <AuthForm
        action={register}
        submit="Crear cuenta"
        footer={<p className="text-sm">¿Ya tienes cuenta? <Link href="/login" className="text-brand-700 hover:underline">Entrar</Link></p>}
      >
        <div className="grid grid-cols-2 gap-3">
          <Input name="firstName" label="Nombre" autoComplete="given-name" />
          <Input name="lastName" label="Apellidos" autoComplete="family-name" />
        </div>
        <Input name="email" label="Email" type="email" autoComplete="email" />
        <Input name="password" label="Contraseña (mínimo 10 caracteres, con mayúscula, minúscula y número)" type="password" autoComplete="new-password" minLength={10} />
        <Input name="confirm" label="Repite la contraseña" type="password" autoComplete="new-password" minLength={10} />
      </AuthForm>
    </div>
  );
}
