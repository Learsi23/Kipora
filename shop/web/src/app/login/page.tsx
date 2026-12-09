import type { Metadata } from "next";
import Link from "next/link";
import { login } from "@/app/actions/auth";
import { AuthForm, Input } from "@/components/auth-form";

export const metadata: Metadata = { title: "Entrar" };

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const { next } = await searchParams;
  return (
    <div className="mx-auto max-w-sm">
      <h1 className="mb-6 text-2xl font-bold">Entrar</h1>
      <AuthForm
        action={login}
        submit="Entrar"
        footer={
          <div className="flex justify-between text-sm">
            <Link href="/register" className="text-brand-700 hover:underline">Crear una cuenta</Link>
            <Link href="/forgot-password" className="text-stone-500 hover:underline">¿Olvidaste la contraseña?</Link>
          </div>
        }
      >
        <input type="hidden" name="next" value={typeof next === "string" ? next : ""} />
        <Input name="email" label="Email" type="email" autoComplete="username" />
        <Input name="password" label="Contraseña" type="password" autoComplete="current-password" />
      </AuthForm>
    </div>
  );
}
