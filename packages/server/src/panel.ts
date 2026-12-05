/**
 * The web panel: a chat to try agents (streamed), costs, approvals, runs and the run inspector (time travel, fork, verify, export), in one page served by the API itself (GET /panel).
 * The page holds no data: it asks for an API key, keeps it in sessionStorage (gone when the tab closes)
 * and calls the same authenticated routes as any other client. Strict CSP: no inline scripts, same origin only.
 */

export const PANEL_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; " +
  "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export const PANEL_HTML = `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Kipora · Panel</title>
<link rel="stylesheet" href="/panel/app.css">
<script type="module" src="/panel/app.js"></script>
</head>
<body>
<div class="viz-root">
  <header>
    <h1>Kipora</h1>
    <form id="login" class="login">
      <label for="key">Clave de API</label>
      <input id="key" type="password" autocomplete="off" placeholder="kip_..." required>
      <button type="submit">Entrar</button>
    </form>
    <button id="logout" class="ghost" hidden>Salir</button>
  </header>
  <p id="status" class="status" role="status"></p>

  <main id="app" hidden>
    <nav class="nav"><a href="#chat">Probar</a><a href="#gasto">Gasto</a><a href="#aprobaciones">Aprobaciones</a><a href="#runs-sec">Runs</a></nav>

    <section id="chat">
      <div class="row">
        <h2>Probar un agente</h2>
        <div class="filters">
          <label>Agente <select id="ch-agent"></select></label>
          <label>Persona <input id="ch-resource" placeholder="resourceId (opcional)" size="16"></label>
          <button id="ch-new" class="ghost" type="button">Nueva conversación</button>
        </div>
      </div>
      <p class="meta">Cada mensaje es un run real (queda en el ledger y cuesta lo que cueste el modelo). La respuesta aparece mientras se escribe. Conversación <span id="ch-thread" class="mono"></span></p>
      <div id="ch-log" class="chatlog" aria-live="polite"></div>
      <form id="ch-form" class="chatform">
        <textarea id="ch-input" placeholder="Escribe como lo haría un cliente… (Enter envía, Mayús+Enter salto de línea)" maxlength="20000" required></textarea>
        <button type="submit">Enviar</button>
      </form>
    </section>

    <section id="gasto">
      <div class="row">
        <h2>Gasto</h2>
        <div class="filters">
          <label>Agrupar por
            <select id="groupBy"><option value="day">Día</option><option value="agent">Agente</option><option value="model">Modelo</option><option value="tenant">Empresa</option></select>
          </label>
          <label>Período
            <select id="range"><option value="7">7 días</option><option value="30" selected>30 días</option><option value="90">90 días</option><option value="0">Todo</option></select>
          </label>
        </div>
      </div>
      <div class="tiles">
        <div class="tile"><span class="label">Gasto total</span><span id="t-cost" class="value">-</span></div>
        <div class="tile"><span class="label" id="t-count-label">Runs</span><span id="t-count" class="value">-</span></div>
        <div class="tile"><span class="label">Tokens entrada / salida</span><span id="t-tokens" class="value">-</span></div>
      </div>
      <div id="chart" class="chart" aria-hidden="true"></div>
      <div id="tooltip" class="tooltip" hidden></div>
      <table id="costs"><thead><tr><th id="c-key">Día</th><th class="num">Gasto (USD)</th><th class="num" id="c-count">Runs</th><th class="num">Tokens entrada</th><th class="num">Tokens salida</th></tr></thead><tbody></tbody></table>
    </section>

    <section id="aprobaciones">
      <h2>Esperando aprobación</h2>
      <div id="approvals"></div>
    </section>

    <section id="runs-sec">
      <div class="row">
        <h2>Runs</h2>
        <div class="filters">
          <label>Estado
            <select id="runStatus"><option value="">Todos</option><option>running</option><option>paused</option><option>waiting</option><option>completed</option><option>failed</option></select>
          </label>
        </div>
      </div>
      <table id="runs"><thead><tr><th>Creado</th><th>Agente / workflow</th><th>Estado</th><th class="num">Gasto (USD)</th><th>Id</th></tr></thead><tbody></tbody></table>
    </section>

    <section id="inspector" hidden>
      <div class="row">
        <h2>Run <span id="i-id" class="mono"></span></h2>
        <div class="actions">
          <span id="i-verify" class="badge"></span>
          <button id="i-export" class="ghost">Descargar export</button>
          <button id="i-close" class="ghost">Cerrar</button>
        </div>
      </div>
      <p id="i-meta" class="meta"></p>
      <label class="slider">Viaje en el tiempo: paso <span id="i-pos"></span>
        <input id="i-slider" type="range" min="0" value="0">
      </label>
      <div class="split">
        <ol id="i-steps" class="steps"></ol>
        <div>
          <div id="i-step" class="step-detail"></div>
          <h3>Conversación en este punto</h3>
          <div id="i-conv" class="conv"></div>
          <form id="i-fork" class="fork" hidden>
            <h3>Bifurcar desde aquí</h3>
            <p class="meta">Lo anterior se reutiliza del ledger (sin volver a llamar al modelo ni a las herramientas); solo se ejecuta lo nuevo.</p>
            <label>Modelo <input id="f-model" placeholder="proveedor/modelo (vacío = el mismo)"></label>
            <label>Etiqueta <input id="f-label" placeholder="fork" maxlength="40"></label>
            <label class="wide">Instrucciones <textarea id="f-instr" placeholder="Vacío = las mismas" maxlength="20000"></textarea></label>
            <button type="submit">Bifurcar</button>
          </form>
        </div>
      </div>
    </section>
  </main>
</div>
</body>
</html>`;

export const PANEL_CSS = `
.viz-root {
  color-scheme: light;
  --surface-0: #f6f6f4; --surface-1: #ffffff; --border: #e3e3e0;
  --text-primary: #191919; --text-secondary: #666666;
  --series-1: #257de0; --grid: #ececea;
  --good: #008a17; --critical: #d92d2e;
}
@media (prefers-color-scheme: dark) {
  .viz-root {
    color-scheme: dark;
    --surface-0: #111111; --surface-1: #191919; --border: #2c2c2c;
    --text-primary: #efefef; --text-secondary: #9c9c9c;
    --series-1: #338ced; --grid: #262626;
    --good: #0aac23; --critical: #eb6263;
  }
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0; }
.viz-root { min-height: 100vh; background: var(--surface-0); color: var(--text-primary);
  font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; padding: 20px 28px 48px; }
header { display: flex; align-items: center; gap: 24px; flex-wrap: wrap; }
h1 { font-size: 20px; margin: 0; } h2 { font-size: 16px; margin: 0; }
.login { display: flex; gap: 8px; align-items: center; }
input, select, button, textarea { font: inherit; color: inherit; }
input, select, textarea { background: var(--surface-1); border: 1px solid var(--border); border-radius: 6px; padding: 5px 8px; }
button { background: var(--text-primary); color: var(--surface-1); border: 0; border-radius: 6px; padding: 6px 12px; cursor: pointer; }
button.ghost { background: transparent; color: var(--text-primary); border: 1px solid var(--border); }
button:disabled { opacity: .5; cursor: default; }
.status { color: var(--text-secondary); min-height: 1.4em; }
.status.error { color: var(--critical); }
section { background: var(--surface-1); border: 1px solid var(--border); border-radius: 10px; padding: 16px 18px; margin-top: 16px; }
.row { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
.filters { display: flex; gap: 16px; color: var(--text-secondary); }
.filters label { display: flex; gap: 6px; align-items: center; }
.tiles { display: flex; gap: 12px; margin: 14px 0; flex-wrap: wrap; }
.tile { flex: 1 1 180px; border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; }
.tile .label { display: block; color: var(--text-secondary); font-size: 12px; }
.tile .value { display: block; font-size: 22px; font-weight: 600; font-variant-numeric: tabular-nums; }
.chart { position: relative; height: 180px; display: flex; align-items: flex-end; gap: 2px; padding: 8px 0 0;
  border-bottom: 1px solid var(--text-secondary); background-image: linear-gradient(var(--grid) 1px, transparent 1px);
  background-size: 100% 45px; background-position: bottom; }
.chart.horizontal { height: auto; display: block; border-bottom: 0; background: none; }
.bar { flex: 1 1 0; min-width: 3px; max-width: 40px; background: var(--series-1); border-radius: 4px 4px 0 0; position: relative; }
.bar::after { content: ""; position: absolute; inset: -6px -1px 0; } /* bigger hover target */
.hbar { display: grid; grid-template-columns: 180px 1fr 90px; gap: 10px; align-items: center; margin: 4px 0; }
.hbar .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-secondary); }
.hbar .track { height: 14px; }
.hbar .fill { height: 100%; background: var(--series-1); border-radius: 0 4px 4px 0; min-width: 2px; }
.hbar .val { font-variant-numeric: tabular-nums; text-align: right; }
.bar:hover, .hbar:hover .fill { filter: brightness(1.15); }
.tooltip { position: fixed; pointer-events: none; background: var(--text-primary); color: var(--surface-1);
  border-radius: 6px; padding: 6px 9px; font-size: 12px; white-space: pre; z-index: 10; }
.empty { color: var(--text-secondary); padding: 12px 0; }
table { width: 100%; border-collapse: collapse; margin-top: 12px; }
th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--border); vertical-align: top; }
th { color: var(--text-secondary); font-weight: 500; font-size: 12px; }
.num { text-align: right; font-variant-numeric: tabular-nums; }
code, .mono { font-family: ui-monospace, Consolas, monospace; font-size: 12px; }
.approval { border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; margin-top: 10px; }
.approval pre { background: var(--surface-0); padding: 8px; border-radius: 6px; overflow: auto; max-height: 200px; margin: 8px 0; }
.approval .warn { color: var(--critical); font-weight: 500; }
.approval .actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.approval textarea { flex: 1 1 260px; min-height: 34px; }
.badge { display: inline-block; padding: 1px 8px; border-radius: 10px; border: 1px solid var(--border); font-size: 12px; }
.badge::before { content: "● "; }
.badge.completed::before { color: var(--good); } .badge.failed::before { color: var(--critical); }
.badge.paused::before, .badge.waiting::before, .badge.running::before { color: var(--text-secondary); }
.badge.ok::before { color: var(--good); } .badge.bad::before { color: var(--critical); }
.actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.linklike { background: none; color: var(--series-1); padding: 0; border-radius: 0; text-decoration: underline; }
.meta { color: var(--text-secondary); margin: 6px 0; }
h3 { font-size: 13px; margin: 14px 0 6px; color: var(--text-secondary); font-weight: 500; }
.slider { display: flex; gap: 10px; align-items: center; margin: 10px 0; color: var(--text-secondary); }
.slider input { flex: 1; }
.split { display: grid; grid-template-columns: minmax(260px, 38%) 1fr; gap: 16px; }
@media (max-width: 800px) { .split { grid-template-columns: 1fr; } }
.steps { list-style: none; margin: 0; padding: 0; max-height: 520px; overflow: auto; border: 1px solid var(--border); border-radius: 8px; }
.steps li { padding: 5px 10px; border-bottom: 1px solid var(--border); cursor: pointer; display: flex; gap: 8px; }
.steps li .seq { color: var(--text-secondary); font-variant-numeric: tabular-nums; min-width: 2.5em; }
.steps li.future { opacity: .45; }
.steps li.current { background: var(--surface-0); outline: 2px solid var(--series-1); outline-offset: -2px; }
.step-detail { border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; }
.step-detail pre, .conv pre { white-space: pre-wrap; word-break: break-word; margin: 6px 0 0; font-family: ui-monospace, Consolas, monospace; font-size: 12px; }
.conv { display: flex; flex-direction: column; gap: 6px; max-height: 420px; overflow: auto; }
.msg { border: 1px solid var(--border); border-radius: 8px; padding: 6px 10px; }
.msg .who { font-size: 12px; color: var(--text-secondary); }
.msg.user { border-left: 3px solid var(--series-1); } .msg.tool { background: var(--surface-0); }
.fork { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; border-top: 1px solid var(--border); margin-top: 14px; }
.fork h3, .fork p { flex-basis: 100%; }
.fork label { display: flex; flex-direction: column; gap: 4px; color: var(--text-secondary); font-size: 12px; }
.fork label.wide { flex-basis: 100%; } .fork textarea { min-height: 60px; }
.nav { display: flex; gap: 18px; margin-top: 12px; }
.nav a { color: var(--text-secondary); text-decoration: none; } .nav a:hover { color: var(--text-primary); }
.chatlog { display: flex; flex-direction: column; gap: 8px; min-height: 120px; max-height: 460px; overflow: auto;
  border: 1px solid var(--border); border-radius: 8px; padding: 10px; background: var(--surface-0); margin-top: 8px; }
.bubble { max-width: 80%; padding: 8px 11px; border-radius: 12px; white-space: pre-wrap; word-break: break-word; }
.bubble.user { align-self: flex-end; background: var(--series-1); color: #fff; border-bottom-right-radius: 4px; }
.bubble.agent { align-self: flex-start; background: var(--surface-1); border: 1px solid var(--border); border-bottom-left-radius: 4px; }
.activity { align-self: flex-start; font-size: 12px; color: var(--text-secondary); font-family: ui-monospace, Consolas, monospace; }
.runline { align-self: flex-start; font-size: 12px; color: var(--text-secondary); display: flex; gap: 8px; align-items: center; }
.chatform { display: flex; gap: 8px; margin-top: 10px; } .chatform textarea { flex: 1; min-height: 44px; }
`;

export const PANEL_JS = `
const $ = (id) => document.getElementById(id);
const KEY = "kipora.apiKey";
const usd = (n) => n < 0.01 && n > 0 ? "$" + n.toFixed(6) : "$" + n.toFixed(2);
const int = (n) => Math.round(n).toLocaleString("es");

function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) k === "class" ? (e.className = v) : (e[k] = v);
  for (const c of children) e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return e;
}

function status(msg, error = false) {
  $("status").textContent = msg;
  $("status").className = "status" + (error ? " error" : "");
}

async function api(path, init = {}) {
  const res = await fetch(path, { ...init, headers: { authorization: "Bearer " + sessionStorage.getItem(KEY), "content-type": "application/json" } });
  const body = await res.json().catch(() => ({}));
  if (res.status === 401) { logout(); throw new Error("Clave no válida"); }
  if (!res.ok) throw new Error(body.message || "Error " + res.status);
  return body;
}

// ---------- costs ----------
const LABELS = { day: ["Día", "Runs"], agent: ["Agente", "Runs"], model: ["Modelo", "Llamadas"], tenant: ["Empresa", "Runs"] };

// Runs without a tenant are grouped under an empty key.
const label = (key, groupBy) => (groupBy === "tenant" && !key ? "(sin empresa)" : key);

async function loadCosts() {
  const groupBy = $("groupBy").value;
  const days = Number($("range").value);
  const q = new URLSearchParams({ groupBy });
  if (days) q.set("from", new Date(Date.now() - days * 86400000).toISOString().slice(0, 10));
  const rows = await api("/costs?" + q);
  const [keyLabel, countLabel] = LABELS[groupBy];
  $("c-key").textContent = keyLabel; $("c-count").textContent = countLabel; $("t-count-label").textContent = countLabel;
  const sum = (f) => rows.reduce((a, r) => a + r[f], 0);
  $("t-cost").textContent = usd(sum("costUsd"));
  $("t-count").textContent = int(sum("count"));
  $("t-tokens").textContent = int(sum("tokensIn")) + " / " + int(sum("tokensOut"));

  const tbody = $("costs").tBodies[0];
  tbody.replaceChildren(...rows.map((r) => el("tr", {},
    el("td", {}, label(r.key, groupBy)), el("td", { class: "num" }, r.costUsd.toFixed(6)), el("td", { class: "num" }, int(r.count)),
    el("td", { class: "num" }, int(r.tokensIn)), el("td", { class: "num" }, int(r.tokensOut)))));
  drawChart(rows, groupBy);
}

function drawChart(rows, groupBy) {
  const chart = $("chart");
  chart.replaceChildren();
  chart.className = "chart" + (groupBy === "day" ? "" : " horizontal");
  const max = Math.max(0, ...rows.map((r) => r.costUsd));
  if (!rows.length || max === 0) {
    chart.className = "chart horizontal";
    chart.append(el("div", { class: "empty" }, rows.length ? "Sin gasto en este período (solo modelos locales)." : "Sin datos en este período."));
    return;
  }
  const tip = (r) => label(r.key, groupBy) + "\\n" + usd(r.costUsd) + " · " + int(r.count) + " " + LABELS[groupBy][1].toLowerCase();
  for (const r of rows) {
    if (groupBy === "day") {
      const bar = el("div", { class: "bar" });
      bar.style.height = Math.max(2, (r.costUsd / max) * 170) + "px";
      hover(bar, tip(r));
      chart.append(bar);
    } else {
      const fill = el("div", { class: "fill" });
      fill.style.width = (r.costUsd / max) * 100 + "%";
      const row = el("div", { class: "hbar" }, el("span", { class: "name", title: label(r.key, groupBy) }, label(r.key, groupBy)), el("div", { class: "track" }, fill), el("span", { class: "val" }, usd(r.costUsd)));
      hover(row, tip(r));
      chart.append(row);
    }
  }
}

function hover(node, text) {
  const t = $("tooltip");
  node.addEventListener("mousemove", (e) => { t.textContent = text; t.hidden = false; t.style.left = e.clientX + 12 + "px"; t.style.top = e.clientY + 12 + "px"; });
  node.addEventListener("mouseleave", () => { t.hidden = true; });
}

// ---------- approvals ----------
async function loadApprovals() {
  const list = await api("/approvals");
  const box = $("approvals");
  if (!list.length) { box.replaceChildren(el("div", { class: "empty" }, "Nada pendiente.")); return; }
  box.replaceChildren(...list.map((a) => {
    const note = el("textarea", { placeholder: "Nota (opcional, la verá el modelo si rechazas)", maxLength: 2000 });
    const decide = async (approved, btns) => {
      btns.forEach((b) => (b.disabled = true));
      try {
        await api("/runs/" + encodeURIComponent(a.runId) + "/approvals/" + encodeURIComponent(a.stepKey),
          { method: "POST", body: JSON.stringify({ approved, ...(note.value.trim() ? { note: note.value.trim() } : {}) }) });
        status(approved ? "Aprobado." : "Rechazado.");
        await refresh();
      } catch (err) { status(err.message, true); btns.forEach((b) => (b.disabled = false)); }
    };
    const yes = el("button", {}, "Aprobar");
    const no = el("button", { class: "ghost" }, "Rechazar");
    yes.onclick = () => decide(true, [yes, no]);
    no.onclick = () => decide(false, [yes, no]);
    return el("div", { class: "approval" },
      el("div", {}, el("b", {}, a.tool), " · agente ", el("span", { class: "mono" }, a.agent), " · ", new Date(a.requestedAt).toLocaleString("es")),
      ...(a.taintedBy ? [el("div", { class: "warn" }, "⚠ El agente leyó contenido no confiable de «" + a.taintedBy + "» antes de pedir esto.")] : []),
      el("pre", {}, JSON.stringify(a.args, null, 2)),
      el("div", { class: "actions" }, note, yes, no));
  }));
}

// ---------- runs ----------
async function loadRuns() {
  const s = $("runStatus").value;
  const runs = await api("/runs?limit=50" + (s ? "&status=" + s : ""));
  $("runs").tBodies[0].replaceChildren(...runs.map((r) => {
    const open = el("button", { class: "linklike mono", title: "Abrir en el inspector" }, r.id);
    open.onclick = () => inspect(r.id).catch((e) => status(e.message, true));
    return el("tr", {},
      el("td", {}, new Date(r.createdAt).toLocaleString("es")), el("td", {}, r.agent),
      el("td", {}, el("span", { class: "badge " + r.status }, r.status)),
      el("td", { class: "num" }, r.costUsd.toFixed(6)), el("td", {}, open));
  }));
}

// ---------- run inspector: time travel, fork, verify, export ----------
let current = null; // { id, run, steps }

async function inspect(id) {
  const path = "/runs/" + encodeURIComponent(id);
  const [run, timeline, check] = await Promise.all([api(path), api(path + "/timeline"), api(path + "/verify")]);
  current = { id, run, steps: timeline.steps };
  $("inspector").hidden = false;
  $("i-id").textContent = id;
  const v = $("i-verify");
  const sig = check.signatures;
  v.className = "badge " + (check.ok ? "ok" : "bad");
  v.textContent = !check.ok ? "Ledger NO íntegro: " + (check.reason || "") :
    sig.count ? "Íntegro · firmado hasta el evento " + sig.lastSignedSeq : "Íntegro (cadena de hashes) · sin firma";
  $("i-meta").textContent = run.status + " · " + usd(run.costUsd) + " · " + int(run.tokensIn) + " / " + int(run.tokensOut) + " tokens" +
    (timeline.forkedFrom ? " · bifurcado de " + timeline.forkedFrom.runId + " (evento " + timeline.forkedFrom.seq + ")" : "");
  const slider = $("i-slider");
  slider.max = String(Math.max(0, current.steps.length - 1));
  $("i-steps").replaceChildren(...current.steps.map((s, i) => {
    const li = el("li", {}, el("span", { class: "seq" }, s.seq), el("span", {}, s.title));
    li.onclick = () => { slider.value = String(i); showStep(i); };
    return li;
  }));
  slider.value = slider.max;
  showStep(Number(slider.max));
  $("inspector").scrollIntoView({ behavior: "smooth", block: "start" });
}

function showStep(i) {
  const s = current.steps[i];
  if (!s) return;
  $("i-pos").textContent = (i + 1) + " de " + current.steps.length;
  [...$("i-steps").children].forEach((li, j) => { li.className = j === i ? "current" : j > i ? "future" : ""; });
  $("i-steps").children[i].scrollIntoView({ block: "nearest" });
  $("i-step").replaceChildren(
    el("div", {}, el("b", {}, s.title)),
    el("div", { class: "meta" }, "Evento " + s.seq + " · " + s.type + " · " + new Date(s.at).toLocaleString("es") +
      " · acumulado " + usd(s.costUsd) + " · " + int(s.tokensIn) + " / " + int(s.tokensOut) + " tokens"),
    ...(s.detail ? [el("pre", {}, s.detail)] : []));
  const conv = current.steps.slice(0, i + 1).filter((x) => x.message).map((x) => x.message);
  $("i-conv").replaceChildren(...(conv.length ? conv.map((m) => el("div", { class: "msg " + m.role },
    el("div", { class: "who" }, m.role === "user" ? "Usuario" : m.role === "assistant" ? "Modelo" : "Herramienta " + (m.name || "")),
    ...(m.content ? [el("pre", {}, m.content)] : []),
    ...(m.toolCalls ? m.toolCalls.map((c) => el("pre", {}, "→ " + c.name + " " + JSON.stringify(c.args))) : []))) :
    [el("div", { class: "empty" }, "Todavía nada.")]));
  $("i-fork").hidden = !s.forkable;
  $("i-fork").dataset.seq = String(s.seq);
}

$("i-slider").addEventListener("input", (e) => showStep(Number(e.target.value)));
$("i-close").onclick = () => { $("inspector").hidden = true; current = null; };
$("i-export").onclick = async () => {
  try {
    const bundle = await api("/runs/" + encodeURIComponent(current.id) + "/export");
    const a = el("a", { href: URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" })), download: current.id + ".json" });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    status("Export descargado. Compruébalo sin servidor: pnpm ledger:verify " + current.id + ".json");
  } catch (err) { status(err.message, true); }
};
$("i-fork").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = e.target.querySelector("button");
  btn.disabled = true;
  const body = { atSeq: Number(e.target.dataset.seq) };
  const model = $("f-model").value.trim(), label = $("f-label").value.trim(), instr = $("f-instr").value.trim();
  if (model) body.model = model;
  if (label) body.label = label;
  if (instr) body.instructions = instr;
  status("Bifurcando…");
  try {
    const r = await api("/runs/" + encodeURIComponent(current.id) + "/fork", { method: "POST", body: JSON.stringify(body) });
    status("Nueva rama " + r.id + ": " + r.status);
    await refresh();
    await inspect(r.id);
  } catch (err) { status(err.message, true); } finally { btn.disabled = false; }
});

// ---------- chat: try an agent, with the answer streamed as it is written ----------
const NL = String.fromCharCode(10);
let chatThread = "";
function newThread() {
  chatThread = "panel-" + crypto.randomUUID().slice(0, 8);
  $("ch-thread").textContent = chatThread;
  $("ch-log").replaceChildren();
}
async function loadAgents() {
  const r = await api("/agents");
  const sel = $("ch-agent");
  const prev = sel.value;
  sel.replaceChildren(...r.agents.map((n) => el("option", { value: n }, n)),
    ...r.workflows.map((n) => el("option", { value: n }, n + " (workflow)")));
  if (prev) sel.value = prev;
}
async function* sse(body) {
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
const short = (v, n = 160) => { const s = typeof v === "string" ? v : JSON.stringify(v); return s && s.length > n ? s.slice(0, n) + "…" : s || ""; };
function activityText(e) {
  const d = e.data;
  switch (e.event) {
    case "tool.called": return "→ " + d.tool + " " + short(d.args);
    case "tool.completed": return "← " + d.tool + ": " + short(d.content);
    case "tool.failed": case "tool.blocked": return "✗ " + d.tool + ": " + short(d.content);
    case "approval.requested": return "⏸ " + d.tool + " espera aprobación (sección Aprobaciones)";
    case "model.escalated": return "↑ escala de " + d.from + " a " + d.to + " (" + d.reason + ")";
    case "model.failed": return "⚠ " + d.model + " falló (" + d.reason + "), se reintenta";
    default: return null;
  }
}
$("ch-new").onclick = newThread;
$("ch-input").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("ch-form").requestSubmit(); } });
$("ch-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = $("ch-input").value.trim();
  const name = $("ch-agent").value;
  if (!text || !name) return;
  const log = $("ch-log");
  const add = (node) => { log.append(node); log.scrollTop = log.scrollHeight; return node; };
  const btn = e.target.querySelector("button");
  btn.disabled = true;
  $("ch-input").value = "";
  add(el("div", { class: "bubble user" }, text));
  const isWorkflow = $("ch-agent").selectedOptions[0].textContent.endsWith("(workflow)");
  let input = text;
  if (isWorkflow) { try { input = JSON.parse(text); } catch { /* plain text */ } }
  const body = { agent: name, input, threadId: chatThread };
  const resource = $("ch-resource").value.trim();
  if (resource) body.resourceId = resource;
  let bubble = null, step = "";
  try {
    const res = await fetch("/runs/stream", { method: "POST", body: JSON.stringify(body),
      headers: { authorization: "Bearer " + sessionStorage.getItem(KEY), "content-type": "application/json" } });
    if (res.status === 401) { logout(); throw new Error("Clave no válida"); }
    if (!res.ok || !res.body) { const err = await res.json().catch(() => ({})); throw new Error(err.message || "Error " + res.status); }
    for await (const m of sse(res.body)) {
      if (m.event === "text") {
        // A new bubble after tool activity; a retried model call (new stepKey, no activity) rewrites the same one.
        if (!bubble) bubble = add(el("div", { class: "bubble agent" }));
        if (m.data.stepKey !== step) { step = m.data.stepKey; bubble.textContent = ""; }
        bubble.textContent += m.data.delta;
        log.scrollTop = log.scrollHeight;
      } else if (m.event === "event") {
        const line = activityText(m.data);
        if (line) { add(el("div", { class: "activity" }, line)); bubble = null; }
      } else if (m.event === "done") {
        const r = m.data;
        if (r.status === "completed") {
          const out = typeof r.output === "string" ? r.output : JSON.stringify(r.output, null, 2);
          if (!bubble) bubble = add(el("div", { class: "bubble agent" }));
          bubble.textContent = out;
        }
        const open = el("button", { class: "linklike mono", type: "button" }, "inspeccionar");
        open.onclick = () => inspect(r.id).catch((err) => status(err.message, true));
        add(el("div", { class: "runline" }, el("span", { class: "badge " + r.status }, r.status),
          usd(r.costUsd) + " · " + int(r.tokensIn) + " / " + int(r.tokensOut) + " tokens" + (r.error ? " · " + r.error : ""), open));
      } else if (m.event === "error") {
        throw new Error(m.data.message);
      }
    }
    refresh();
  } catch (err) {
    status(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

async function refresh() {
  try {
    await Promise.all([loadCosts(), loadApprovals(), loadRuns()]);
    status("Actualizado " + new Date().toLocaleTimeString("es"));
  } catch (err) { status(err.message, true); }
}

function show(loggedIn) {
  $("app").hidden = !loggedIn; $("login").hidden = loggedIn; $("logout").hidden = !loggedIn;
}
function logout() { sessionStorage.removeItem(KEY); show(false); }

$("login").addEventListener("submit", (e) => {
  e.preventDefault();
  sessionStorage.setItem(KEY, $("key").value.trim());
  $("key").value = "";
  show(true); refresh(); loadAgents().catch((err) => status(err.message, true));
});
$("logout").onclick = () => { logout(); status(""); };
for (const id of ["groupBy", "range"]) $(id).onchange = () => loadCosts().catch((e) => status(e.message, true));
$("runStatus").onchange = () => loadRuns().catch((e) => status(e.message, true));
newThread();
if (sessionStorage.getItem(KEY)) { show(true); refresh(); loadAgents().catch((err) => status(err.message, true)); } else show(false);
setInterval(() => { if (sessionStorage.getItem(KEY) && !document.hidden) refresh(); }, 15000);
`;
