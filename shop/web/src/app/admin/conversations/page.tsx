import type { Metadata } from "next";
import { api } from "@/lib/api";
import { plain, when } from "@/lib/format";
import { Notice } from "@/components/ui";

export const metadata: Metadata = { title: "Conversations" };

interface Conversation {
  thread: string;
  agent: string;
  last: string;
  messages: { createdAt: string; question: string; answer: string; status: string }[];
}

/** What visitors asked the bots and what they were told: the way to see if the instructions and documents work. */
export default async function ConversationsPage() {
  const conversations = await api<Conversation[]>("/api/admin/ai/conversations");
  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-bold">Conversations</h1>
        <p className="text-stone-500">The bots' last 50 conversations. If something is wrong, change the instructions or upload a document.</p>
      </div>
      {!conversations.ok && <Notice kind="error">{conversations.message}</Notice>}
      {conversations.ok && conversations.data.length === 0 && <Notice>Nobody has talked to the bots yet.</Notice>}
      {conversations.ok &&
        conversations.data.map((c) => (
          <details key={c.thread} className="card p-4">
            <summary className="cursor-pointer text-sm">
              <span className="font-medium">{c.thread.split(":")[1] ?? "bot"}</span>{" "}
              <span className="text-stone-500">
                · {c.messages.length} messages · {when(c.last)} · <span className="font-mono">{c.agent}</span>
              </span>
              <p className="mt-1 truncate text-stone-600">{c.messages[0]?.question}</p>
            </summary>
            <div className="mt-3 space-y-2">
              {c.messages.map((m, i) => (
                <div key={i} className="space-y-1 text-sm">
                  <p className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap rounded-lg bg-violet-700 px-3 py-2 text-white">{m.question}</p>
                  <p className="w-fit max-w-[85%] whitespace-pre-wrap rounded-lg border border-stone-200 bg-white px-3 py-2">
                    {m.status === "completed" ? plain(m.answer) : `(${m.status})`}
                  </p>
                </div>
              ))}
            </div>
          </details>
        ))}
    </div>
  );
}
