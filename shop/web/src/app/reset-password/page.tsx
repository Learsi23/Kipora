import type { Metadata } from "next";
import Link from "next/link";
import { resetPassword } from "@/app/actions/auth";
import { AuthForm, Input } from "@/components/auth-form";
import { Notice } from "@/components/ui";

export const metadata: Metadata = { title: "New password", robots: { index: false } };

/** From the email: /reset-password?email=…&token=… */
export default async function ResetPasswordPage({ searchParams }: PageProps<"/reset-password">) {
  const { email, token } = await searchParams;
  if (typeof email !== "string" || typeof token !== "string") {
    return <Notice kind="error">The link is incomplete. Open it from the email.</Notice>;
  }
  return (
    <div className="mx-auto max-w-sm">
      <h1 className="mb-6 text-2xl font-bold">New password</h1>
      <AuthForm action={resetPassword} submit="Save" footer={<Link href="/login" className="text-sm text-brand-700 hover:underline">Go to sign in</Link>}>
        <input type="hidden" name="email" value={email} />
        <input type="hidden" name="token" value={token} />
        <Input name="password" label="New password (at least 10 characters, with an upper-case letter, a lower-case letter and a number)" type="password" autoComplete="new-password" minLength={10} />
        <Input name="confirm" label="Repeat it" type="password" autoComplete="new-password" minLength={10} />
      </AuthForm>
    </div>
  );
}
