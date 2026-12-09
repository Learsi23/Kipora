/*
 * Kipora chat widget. Paste on any page (the owner must allow that site in Panel → Bots):
 *
 *   <script src="https://YOUR-SHOP/widget.js" data-bot="tienda" async></script>
 *
 * It draws the button (bubble, robot or the shop's logo) in a shadow root, so the page's CSS
 * cannot break it and it cannot break the page. Every text from the server is set with
 * textContent, never as HTML. The conversation id lives in localStorage on the visitor's browser.
 */
(function () {
  var me = document.currentScript;
  var slug = me && me.getAttribute("data-bot");
  if (!slug || !/^[a-z0-9][a-z0-9-]{1,59}$/.test(slug)) return;
  var base = new URL(me.src).origin;
  var api = base + "/api/bots/" + slug;

  var ICONS = {
    Bubble:
      '<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg>',
    Robot:
      '<svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="8" width="16" height="12" rx="3"/><path d="M12 4v4M9 13h.01M15 13h.01M9.5 17h5"/><circle cx="12" cy="3.5" r="1"/></svg>',
  };

  function threadId() {
    var key = "kipora-bot-" + slug;
    var id = null;
    try { id = localStorage.getItem(key); } catch (e) {}
    if (!id || !/^[0-9a-f-]{36}$/.test(id)) {
      id = crypto.randomUUID();
      try { localStorage.setItem(key, id); } catch (e) {}
    }
    return id;
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  fetch(api).then(function (r) { return r.ok ? r.json() : null; }).then(function (bot) {
    if (!bot) return;
    var color = /^#[0-9a-fA-F]{6}$/.test(bot.color) ? bot.color : "#7c3aed";
    var side = bot.position === "left" ? "left" : "right";

    var host = el("div");
    host.style.cssText = "position:fixed;bottom:20px;" + side + ":20px;z-index:2147483000;";
    var root = host.attachShadow({ mode: "open" });
    var style = el("style");
    style.textContent =
      ":host{all:initial;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}" +
      ".btn{width:60px;height:60px;border-radius:50%;border:0;cursor:pointer;color:#fff;background:" + color + ";display:flex;align-items:center;justify-content:center;box-shadow:0 6px 20px rgba(0,0,0,.25);padding:0;overflow:hidden}" +
      ".btn img{width:100%;height:100%;object-fit:cover}" +
      ".panel{position:absolute;bottom:72px;" + side + ":0;width:340px;max-width:calc(100vw - 40px);height:460px;max-height:calc(100vh - 120px);background:#fff;color:#111;border-radius:14px;box-shadow:0 10px 40px rgba(0,0,0,.25);display:none;flex-direction:column;overflow:hidden}" +
      ".panel.open{display:flex}" +
      ".head{background:" + color + ";color:#fff;padding:12px 14px;font-weight:600;display:flex;justify-content:space-between;align-items:center}" +
      ".head button{background:none;border:0;color:#fff;font-size:20px;cursor:pointer;line-height:1}" +
      ".msgs{flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:8px;background:#f7f7f8}" +
      ".m{max-width:85%;padding:8px 11px;border-radius:12px;font-size:14px;line-height:1.4;white-space:pre-wrap;word-wrap:break-word}" +
      ".bot{background:#fff;border:1px solid #e5e5e5;align-self:flex-start}" +
      ".me{background:" + color + ";color:#fff;align-self:flex-end}" +
      ".typing{color:#888;font-style:italic}" +
      "form{display:flex;border-top:1px solid #eee}" +
      "input{flex:1;border:0;padding:12px;font-size:14px;outline:none}" +
      "form button{border:0;background:none;color:" + color + ";font-weight:600;padding:0 14px;cursor:pointer}" +
      ".foot{font-size:10px;color:#aaa;text-align:center;padding:3px}";
    root.appendChild(style);

    var panel = el("div", "panel");
    var head = el("div", "head");
    head.appendChild(el("span", null, bot.name));
    var close = el("button", null, "×");
    close.setAttribute("aria-label", "Cerrar");
    head.appendChild(close);
    var msgs = el("div", "msgs");
    var form = el("form");
    var input = el("input");
    input.placeholder = "Escribe tu pregunta…";
    input.maxLength = 1000;
    var sendBtn = el("button", null, "Enviar");
    sendBtn.type = "submit";
    form.appendChild(input);
    form.appendChild(sendBtn);
    panel.appendChild(head);
    panel.appendChild(msgs);
    panel.appendChild(form);
    panel.appendChild(el("div", "foot", "Respuestas generadas por IA · Kipora"));

    var btn = el("button", "btn");
    btn.setAttribute("aria-label", bot.name);
    if (bot.shape === "Logo" && bot.hasLogo) {
      var img = el("img");
      img.alt = bot.name;
      img.src = api + "/logo";
      img.onerror = function () { btn.innerHTML = ICONS.Bubble; };
      btn.appendChild(img);
    } else {
      btn.innerHTML = ICONS[bot.shape] || ICONS.Bubble; // fixed icons from this file, not server text
    }

    root.appendChild(panel);
    root.appendChild(btn);
    document.body.appendChild(host);

    var greeted = false;
    function add(cls, text) {
      var m = el("div", "m " + cls, text);
      msgs.appendChild(m);
      msgs.scrollTop = msgs.scrollHeight;
      return m;
    }
    function toggle() {
      panel.classList.toggle("open");
      if (panel.classList.contains("open")) {
        if (!greeted && bot.greeting) { add("bot", bot.greeting); greeted = true; }
        input.focus();
      }
    }
    btn.addEventListener("click", toggle);
    close.addEventListener("click", toggle);

    var busy = false;
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var text = input.value.trim();
      if (!text || busy) return;
      busy = true;
      input.value = "";
      add("me", text);
      var reply = add("bot typing", "Escribiendo…");
      fetch(api + "/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text, thread: threadId() }),
      }).then(function (res) {
        if (!res.ok || !res.body) {
          return res.json().catch(function () { return {}; }).then(function (b) { throw new Error(b.error || "error"); });
        }
        var reader = res.body.getReader();
        var decoder = new TextDecoder();
        var buffer = "";
        function finish(t) { reply.className = "m bot"; reply.textContent = t; msgs.scrollTop = msgs.scrollHeight; }
        function pump() {
          return reader.read().then(function (r) {
            if (r.done) return;
            buffer += decoder.decode(r.value, { stream: true });
            var lines = buffer.split("\n");
            buffer = lines.pop();
            lines.forEach(function (line) {
              if (!line) return;
              var m; try { m = JSON.parse(line); } catch (x) { return; }
              if (m.type === "tool") reply.textContent = "Buscando…";
              else if (m.type === "done") finish(m.text || "Perdona, no he podido responder. Inténtalo de nuevo.");
              else if (m.type === "error") finish("Perdona, algo ha fallado. Inténtalo de nuevo.");
            });
            return pump();
          });
        }
        return pump();
      }).catch(function (err) {
        reply.className = "m bot";
        reply.textContent = err && err.message && err.message !== "error" ? err.message : "Perdona, algo ha fallado. Inténtalo de nuevo.";
      }).then(function () { busy = false; });
    });
  });
})();
