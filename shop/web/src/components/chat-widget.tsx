"use client";

import { useEffect, useRef, useState } from "react";
import { plain } from "@/lib/format";

interface Message {
  role: "user" | "assistant";
  text: string;
  pending?: boolean;
  error?: boolean;
}

const GREETING: Message = {
  role: "assistant",
  text: "¡Hola! Soy el asistente de Tiendaza. Puedo buscar productos o mirar tu pedido (necesito el número y tu email). ¿En qué te ayudo?",
};

/** The customer chat: talks to /api/chat on this server, never to Kipora directly. */
export function ChatWidget() {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>([GREETING]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [working, setWorking] = useState("");
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Braces matter: newer browsers return a Promise from scrollIntoView, and an effect may only return a cleanup.
    void bottom.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, open]);

  function updateLast(change: (m: Message) => Message) {
    setMessages((all) => [...all.slice(0, -1), change(all[all.length - 1])]);
  }

  async function send() {
    const text = input.trim();
    if (!text || busy) return;
    setInput("");
    setBusy(true);
    setWorking("Pensando…");
    setMessages((all) => [...all, { role: "user", text }, { role: "assistant", text: "", pending: true }]);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text }),
      });
      if (!res.ok || !res.body) {
        const problem = (await res.json().catch(() => ({}))) as { error?: string };
        updateLast(() => ({ role: "assistant", text: problem.error ?? "No he podido responder. Inténtalo otra vez.", error: true }));
        return;
      }

      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      let step = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines.filter(Boolean)) {
          const m = JSON.parse(line) as { type: string; delta?: string; step?: string; text?: string | null; failed?: boolean };
          if (m.type === "text") {
            // A new model step (after looking something up) starts a fresh answer.
            const fresh = m.step !== step;
            step = m.step ?? step;
            setWorking("");
            updateLast((last) => ({ ...last, text: (fresh ? "" : last.text) + (m.delta ?? "") }));
          } else if (m.type === "tool") {
            setWorking("Buscando en la tienda…");
          } else if (m.type === "done") {
            updateLast((last) =>
              m.failed
                ? { role: "assistant", text: "No he podido responder. Escribe a hej@tiendaza.se.", error: true }
                : { role: "assistant", text: m.text ?? last.text },
            );
          } else if (m.type === "error") {
            updateLast(() => ({ role: "assistant", text: "El asistente no está disponible ahora mismo.", error: true }));
          }
        }
      }
    } catch {
      updateLast(() => ({ role: "assistant", text: "Se cortó la conexión. Inténtalo otra vez.", error: true }));
    } finally {
      setBusy(false);
      setWorking("");
    }
  }

  if (!open) {
    return (
      <button onClick={() => setOpen(true)} className="btn-primary fixed bottom-5 right-5 z-30 rounded-full px-5 py-3 shadow-lg">
        ¿Te ayudo?
      </button>
    );
  }

  return (
    <div className="fixed bottom-5 right-5 z-30 flex h-[32rem] w-[min(24rem,calc(100vw-2.5rem))] flex-col overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-2xl">
      <div className="flex items-center justify-between bg-brand-700 px-4 py-3 text-white">
        <div>
          <p className="font-semibold">Asistente de Tiendaza</p>
          <p className="text-xs text-brand-100">Respuestas generadas por IA</p>
        </div>
        <button onClick={() => setOpen(false)} aria-label="Cerrar chat" className="text-xl leading-none">×</button>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        {messages.map((m, i) => (
          <div key={i} className={m.role === "user" ? "flex justify-end" : "flex"}>
            <p
              className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-3 py-2 text-sm ${
                m.role === "user"
                  ? "bg-brand-600 text-white"
                  : m.error
                    ? "bg-red-50 text-red-800"
                    : "bg-stone-100 text-stone-800"
              }`}
            >
              {plain(m.text) || (m.pending ? working || "…" : "")}
            </p>
          </div>
        ))}
        <div ref={bottom} />
      </div>

      <form
        className="flex gap-2 border-t border-stone-200 p-3"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          maxLength={1000}
          placeholder={busy ? "Respondiendo…" : "Escribe tu pregunta"}
          className="input"
          disabled={busy}
          aria-label="Mensaje"
        />
        <button className="btn-primary" disabled={busy || !input.trim()}>Enviar</button>
      </form>
    </div>
  );
}
