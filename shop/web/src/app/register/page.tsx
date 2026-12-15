import type { Metadata } from "next";
import Link from "next/link";
import { register } from "@/app/actions/auth";
import { AuthForm, Input } from "@/components/auth-form";

export const metadata: Metadata = { title: "Create account" };

export default function RegisterPage() {
  return (
    <div className="mx-auto max-w-sm">
      <h1 className="mb-6 text-2xl font-bold">Create an account</h1>
      <AuthForm
        action={register}
        submit="Create account"
        footer={<p className="text-sm">Already have an account? <Link href="/login" className="text-brand-700 hover:underline">Sign in</Link></p>}
      >
        <div className="grid grid-cols-2 gap-3">
          <Input name="firstName" label="First name" autoComplete="given-name" />
          <Input name="lastName" label="Last name" autoComplete="family-name" />
        </div>
        <Input name="email" label="Email" type="email" autoComplete="email" />
        <Input name="password" label="Password (at least 10 characters, with an upper-case letter, a lower-case letter and a number)" type="password" autoComplete="new-password" minLength={10} />
        <Input name="confirm" label="Repeat the password" type="password" autoComplete="new-password" minLength={10} />
      </AuthForm>
    </div>
  );
}
