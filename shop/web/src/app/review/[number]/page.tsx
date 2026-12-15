import type { Metadata } from "next";
import { ReviewForm } from "./review-form";

export const metadata: Metadata = { title: "Rate your order", robots: { index: false } };

/** Opened from the signed link in the follow-up email: /review/140001?t=<token>. */
export default async function ReviewPage({ params, searchParams }: PageProps<"/review/[number]">) {
  const { number } = await params;
  const { t } = await searchParams;
  return (
    <div className="mx-auto max-w-lg">
      <h1 className="text-2xl font-bold">How was your order {number}?</h1>
      <p className="mt-2 text-stone-600">Your opinion helps us improve. If something went wrong, tell us and we will write to you.</p>
      <ReviewForm orderNumber={number} token={typeof t === "string" ? t : ""} />
    </div>
  );
}
