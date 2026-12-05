/**
 * The web panel: costs, approvals and runs, in one page served by the API itself (GET /panel).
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
    <section>
      <div class="row">
        <h2>Gasto</h2>
        <div class="filters">
          <label>Agrupar por
            <select id="groupBy"><option value="day">Día</option><option value="agent">Agente</option><option value="model">Modelo</option></select>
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

    <section>
      <h2>Esperando aprobación</h2>
      <div id="approvals"></div>
    </section>

    <section>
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
const LABELS = { day: ["Día", "Runs"], agent: ["Agente", "Runs"], model: ["Modelo", "Llamadas"] };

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
    el("td", {}, r.key), el("td", { class: "num" }, r.costUsd.toFixed(6)), el("td", { class: "num" }, int(r.count)),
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
  const tip = (r) => r.key + "\\n" + usd(r.costUsd) + " · " + int(r.count) + " " + LABELS[groupBy][1].toLowerCase();
  for (const r of rows) {
    if (groupBy === "day") {
      const bar = el("div", { class: "bar" });
      bar.style.height = Math.max(2, (r.costUsd / max) * 170) + "px";
      hover(bar, tip(r));
      chart.append(bar);
    } else {
      const fill = el("div", { class: "fill" });
      fill.style.width = (r.costUsd / max) * 100 + "%";
      const row = el("div", { class: "hbar" }, el("span", { class: "name", title: r.key }, r.key), el("div", { class: "track" }, fill), el("span", { class: "val" }, usd(r.costUsd)));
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
  $("runs").tBodies[0].replaceChildren(...runs.map((r) => el("tr", {},
    el("td", {}, new Date(r.createdAt).toLocaleString("es")), el("td", {}, r.agent),
    el("td", {}, el("span", { class: "badge " + r.status }, r.status)),
    el("td", { class: "num" }, r.costUsd.toFixed(6)), el("td", { class: "mono" }, r.id))));
}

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
  show(true); refresh();
});
$("logout").onclick = () => { logout(); status(""); };
for (const id of ["groupBy", "range"]) $(id).onchange = () => loadCosts().catch((e) => status(e.message, true));
$("runStatus").onchange = () => loadRuns().catch((e) => status(e.message, true));
if (sessionStorage.getItem(KEY)) { show(true); refresh(); } else show(false);
setInterval(() => { if (sessionStorage.getItem(KEY) && !document.hidden) refresh(); }, 15000);
`;
