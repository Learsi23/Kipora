import type { Metadata } from "next";
import { forgotPassword } from "@/app/actions/auth";
import { AuthForm, Input } from "@/components/auth-form";

export const metadata: Metadata = { title: "Recover password" };

export default function ForgotPasswordPage() {
  return (
    <div className="mx-auto max-w-sm">
      <h1 className="mb-6 text-2xl font-bold">Recover your password</h1>
      <AuthForm action={forgotPassword} submit="Send link">
        <Input name="email" label="Your account email" type="email" autoComplete="email" />
      </AuthForm>
    </div>
  );
}
