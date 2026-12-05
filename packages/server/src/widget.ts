/**
 * The chat widget that any web page can embed (GET /widget.js):
 *
 *   <script src="https://kipora.example.com/widget.js" data-key="kpw_..." data-agent="soporte" defer></script>
 *
 * Optional: data-title, data-welcome, data-color (#rrggbb), data-position ("left" | "right").
 * It draws a chat bubble inside a Shadow DOM (the page's CSS cannot break it, and it cannot break the page),
 * talks to POST /widget/chat with the PUBLIC widget key, and shows the answer as it is written.
 * Every text goes in with textContent: nothing the model or the visitor writes is ever interpreted as HTML.
 */
export const WIDGET_JS = String.raw`(() => {
  "use strict";
  const script = document.currentScript;
  if (!script) return;
  const d = script.dataset;
  const key = d.key, agent = d.agent;
  if (!key || !agent) { console.warn("Kipora widget: data-key and data-agent are required"); return; }
  const base = new URL(script.src).origin;
  const color = /^#[0-9a-fA-F]{6}$/.test(d.color || "") ? d.color : "#257de0";
  const left = d.position === "left";
  const store = "kipora.widget.thread." + agent;
  const NL = String.fromCharCode(10);

  const host = document.createElement("div");
  host.style.cssText = "position:fixed;bottom:20px;z-index:2147483000;" + (left ? "left:20px;" : "right:20px;");
  const root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent =
    ":host{all:initial}*{box-sizing:border-box;font:14px/1.45 system-ui,-apple-system,'Segoe UI',sans-serif}[hidden]{display:none!important}" +
    ".bubble{width:56px;height:56px;border-radius:50%;border:0;background:" + color + ";color:#fff;cursor:pointer;" +
    "box-shadow:0 4px 14px rgba(0,0,0,.25);font-size:24px;display:block;margin-left:auto}" +
    ".panel{width:min(360px,calc(100vw - 40px));height:min(520px,calc(100vh - 110px));background:#fff;color:#191919;" +
    "border-radius:12px;box-shadow:0 8px 30px rgba(0,0,0,.25);display:flex;flex-direction:column;overflow:hidden;margin-bottom:12px}" +
    ".head{background:" + color + ";color:#fff;padding:10px 14px;display:flex;justify-content:space-between;align-items:center}" +
    ".head b{font-weight:600}.head button{background:none;border:0;color:#fff;font-size:18px;cursor:pointer}" +
    ".msgs{flex:1;overflow:auto;padding:12px;display:flex;flex-direction:column;gap:8px;background:#f6f6f4}" +
    ".m{max-width:85%;padding:8px 11px;border-radius:12px;white-space:pre-wrap;word-break:break-word}" +
    ".m.u{align-self:flex-end;background:" + color + ";color:#fff;border-bottom-right-radius:4px}" +
    ".m.a{align-self:flex-start;background:#fff;border:1px solid #e3e3e0;border-bottom-left-radius:4px}" +
    ".m.e{align-self:center;color:#d92d2e;font-size:12px;background:none}" +
    ".typing{color:#666;font-size:12px;padding:0 12px 6px;background:#f6f6f4;min-height:18px}" +
    "form{display:flex;gap:8px;padding:10px;border-top:1px solid #e3e3e0}" +
    "textarea{flex:1;resize:none;height:40px;border:1px solid #e3e3e0;border-radius:8px;padding:8px;color:#191919;background:#fff}" +
    "form button{background:" + color + ";color:#fff;border:0;border-radius:8px;padding:0 14px;cursor:pointer}" +
    "button:disabled{opacity:.5;cursor:default}" +
    "@media (prefers-color-scheme: dark){.panel{background:#191919;color:#efefef}.msgs,.typing{background:#111}" +
    ".m.a{background:#191919;border-color:#2c2c2c;color:#efefef}textarea{background:#111;color:#efefef;border-color:#2c2c2c}form{border-color:#2c2c2c}}";
  root.append(style);

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
  const panel = el("div", "panel");
  panel.hidden = true;
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", d.title || "Chat");
  const head = el("div", "head");
  const close = el("button", "", "×");
  close.setAttribute("aria-label", "Cerrar");
  head.append(el("b", "", d.title || "Asistente"), close);
  const msgs = el("div", "msgs");
  msgs.setAttribute("aria-live", "polite");
  const typing = el("div", "typing");
  const form = el("form");
  const input = el("textarea");
  input.placeholder = "Escribe tu mensaje…";
  input.maxLength = 2000;
  input.setAttribute("aria-label", "Mensaje");
  const send = el("button", "", "Enviar");
  send.type = "submit";
  form.append(input, send);
  panel.append(head, msgs, typing, form);
  const bubble = el("button", "bubble", "💬");
  bubble.setAttribute("aria-label", "Abrir chat");
  root.append(panel, bubble);

  const add = (cls, text) => { const m = el("div", "m " + cls, text); msgs.append(m); msgs.scrollTop = msgs.scrollHeight; return m; };
  if (d.welcome) add("a", d.welcome);
  const toggle = (open) => { panel.hidden = !open; bubble.setAttribute("aria-label", open ? "Cerrar chat" : "Abrir chat"); if (open) input.focus(); };
  bubble.onclick = () => toggle(panel.hidden);
  close.onclick = () => toggle(false);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); } });

  async function* events(body) {
    const reader = body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true }).split(String.fromCharCode(13)).join("");
      let i;
      while ((i = buf.indexOf(NL + NL)) !== -1) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        let event = "message", data = "";
        for (const line of block.split(NL)) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) data += line.slice(5).trim();
        }
        if (data) yield { event, data: JSON.parse(data) };
      }
    }
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    input.value = "";
    add("u", text);
    send.disabled = true;
    typing.textContent = "Escribiendo…";
    let answer = null, step = "";
    try {
      const res = await fetch(base + "/widget/chat", {
        method: "POST",
        headers: { authorization: "Bearer " + key, "content-type": "application/json" },
        body: JSON.stringify({ message: text, agent, thread: sessionStorage.getItem(store) || undefined }),
      });
      if (!res.ok || !res.body) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.message || "Error " + res.status);
      }
      for await (const m of events(res.body)) {
        if (m.event === "text") {
          if (!answer) answer = add("a", "");
          if (m.data.stepKey !== step) { step = m.data.stepKey; answer.textContent = ""; }
          answer.textContent += m.data.delta;
          msgs.scrollTop = msgs.scrollHeight;
        } else if (m.event === "busy") {
          typing.textContent = "Consultando…";
        } else if (m.event === "done") {
          if (m.data.thread) sessionStorage.setItem(store, m.data.thread);
          if (!answer) answer = add("a", "");
          answer.textContent = m.data.text;
        } else if (m.event === "error") {
          throw new Error(m.data.message);
        }
      }
    } catch (err) {
      add("e", err && err.message ? err.message : "No se pudo enviar el mensaje");
    } finally {
      typing.textContent = "";
      send.disabled = false;
    }
  });

  (document.body || document.documentElement).append(host);
})();
`;
