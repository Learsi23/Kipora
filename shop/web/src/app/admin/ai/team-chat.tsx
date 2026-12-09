"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { teamChat } from "@/app/actions/admin";
import { plain } from "@/lib/format";

interface Message {
  role: "user" | "assistant";
  text: string;
  error?: boolean;
}

export function TeamChat() {
  // One conversation per tab: the agent remembers what was said in it.
  const thread = useRef(crypto.randomUUID());
  const router = useRouter();
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);

  async function send() {
    const text = input.trim();
    if (!text || busy) return;
    setInput("");
    setBusy(true);
    setMessages((m) => [...m, { role: "user", text }]);
    try {
      const reply = await teamChat(text, thread.current);
      setMessages((m) => [...m, reply.error ? { role: "assistant", text: reply.error, error: true } : { role: "assistant", text: reply.answer ?? "" }]);
      if (reply.paused) router.refresh(); // the new approval appears above
    } catch {
      setMessages((m) => [...m, { role: "assistant", text: "No se pudo contactar con el asistente.", error: true }]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card flex h-[28rem] flex-col">
      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        {messages.length === 0 && (
          <p className="text-sm text-stone-500">
            Prueba: «¿Qué categoría vendió más en noviembre de 2026?» o «Devuelve 50 kr del pedido 140001, llegó una taza rota».
          </p>
        )}
        {messages.map((m, i) => (
          <div key={i} className={m.role === "user" ? "flex justify-end" : "flex"}>
            <p className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-3 py-2 text-sm ${m.role === "user" ? "bg-stone-900 text-white" : m.error ? "bg-red-50 text-red-800" : "bg-stone-100"}`}>
              {plain(m.text)}
            </p>
          </div>
        ))}
        {busy && <p className="text-sm text-stone-500">El asistente está trabajando… (con un modelo local puede tardar un minuto)</p>}
      </div>
      <form
        className="flex gap-2 border-t border-stone-200 p-3"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <input value={input} onChange={(e) => setInput(e.target.value)} maxLength={2000} disabled={busy} className="input" placeholder="Escribe al asistente del equipo" aria-label="Mensaje" />
        <button className="btn-primary" disabled={busy || !input.trim()}>Enviar</button>
      </form>
    </div>
  );
}
