// Kipora Studio: the page. Plain JavaScript, no build step.
// Every text the server or the model sends is put in the page with textContent: it is never read as HTML.
"use strict";

const KEY_STORE = "kipora.studio.key";
const state = {
  key: sessionStorage.getItem(KEY_STORE),
  view: "agents",       // "agents" | "inbox"
  agents: [],
  current: null,        // id of the agent being edited
  draft: null,          // the spec being edited (an object)
  published: null,
  version: 0,
  check: null,          // { ok, errors }
  message: null,        // { kind: "ok" | "error", text, list? }
  showJson: false,
  chat: [],             // [{ who: "user" | "bot" | "sys", text, tools? }]
  thread: null,
  busy: false,
  info: null,
  newSecret: null,      // { id, secret } of the webhook just created: shown once
  openHook: null,       // id of the webhook whose deliveries are shown
  creating: false,      // the "new agent" card is shown
  assist: [],           // conversation with the creator assistant: [{ who: "user" | "bot" | "sys", text, notes? }]
  assistThread: null,
  undo: null,           // the draft before the assistant's last change
};

// ---------- small helpers ----------

/** h("div", { class: "x", onclick: fn }, "text", child...) creates an element. Strings become text, never HTML. */
function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "value") el.value = v;
    else if (k === "checked") el.checked = !!v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: { authorization: `Bearer ${state.key}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401) {
    logout("La clave no es válida o ha caducado.");
    throw new Error("unauthorized");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok && res.status !== 422) throw new Error(data.message || `Error ${res.status}`);
  return data;
}

const newThread = () => crypto.randomUUID();
const deepCopy = (v) => JSON.parse(JSON.stringify(v));
const BLOCK_NAMES = { facts: "Datos fijos", knowledge: "Documentos", collect: "Recoger datos", handoff: "Pasar al equipo" };
const RULE_NAMES = {
  figures_from_tools: "Cifras solo de sus datos (precios, horas, teléfonos)",
  no_claims_without_tool: "No decir que algo se ha guardado o pasado al equipo sin hacerlo",
  no_tool_talk: "No hablar de \"herramientas\" con el cliente",
  consult_before_answering: "Consultar sus datos antes de contestar una pregunta",
};
const ALL_RULES = Object.keys(RULE_NAMES);

// ---------- login ----------

function logout(reason) {
  sessionStorage.removeItem(KEY_STORE);
  state.key = null;
  render(reason);
}

function loginView(reason) {
  const input = h("input", { type: "password", placeholder: "kip_...", autocomplete: "off" });
  const go = async () => {
    state.key = input.value.trim();
    if (!state.key) return;
    try {
      state.info = await api("GET", "/studio/api/info");
      sessionStorage.setItem(KEY_STORE, state.key);
      await loadAgents();
      render();
    } catch (e) {
      if (e.message !== "unauthorized") render("No se pudo conectar: " + e.message);
    }
  };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
  return h("div", { class: "card login" },
    h("h2", {}, "Kipora Studio"),
    h("p", {}, "Pega tu clave de administración. La creó ", h("code", {}, "npx kipora init"), " y está en ", h("code", {}, "kipora-data/clave-admin.txt"), "."),
    reason ? h("div", { class: "errors" }, reason) : null,
    input,
    h("div", { class: "actions" }, h("button", { class: "primary", onclick: go }, "Entrar")));
}

// ---------- data ----------

async function loadAgents() {
  state.agents = await api("GET", "/studio/api/agents");
}

async function openAgent(id, keepAssistant) {
  const row = await api("GET", `/studio/api/agents/${id}`);
  if (!keepAssistant) {
    state.assist = [];
    state.assistThread = newThread();
    state.undo = null;
  }
  state.creating = false;
  state.current = id;
  state.draft = row.draft;
  state.published = row.published;
  state.version = row.version;
  state.check = row.check;
  state.message = null;
  state.chat = [];
  state.thread = newThread();
  render();
}

async function save(silent) {
  const r = await api("PUT", `/studio/api/agents/${state.current}`, { spec: state.draft });
  state.check = r.check;
  if (!silent) state.message = r.check.ok ? { kind: "ok", text: "Borrador guardado." } : { kind: "error", text: "Borrador guardado, pero todavía tiene errores:", list: r.check.errors };
  await loadAgents();
  render();
  return r.check.ok;
}

async function publish() {
  if (!(await save(true))) {
    state.message = { kind: "error", text: "No se puede publicar todavía:", list: state.check.errors };
    return render();
  }
  state.busy = true;
  render();
  try {
    const r = await api("POST", `/studio/api/agents/${state.current}/publish`);
    state.message = r.ok
      ? { kind: "ok", text: `Publicado (versión ${r.version}). Ya responde en tu web y en la API.` }
      : { kind: "error", text: "No se pudo publicar:", list: r.errors };
    if (r.ok) {
      state.published = deepCopy(state.draft);
      state.version = r.version;
    }
  } finally {
    state.busy = false;
    await loadAgents();
    render();
  }
}

async function removeAgent() {
  if (!confirm(`¿Borrar "${state.current}"? Dejará de responder y no se puede deshacer.`)) return;
  await api("DELETE", `/studio/api/agents/${state.current}`);
  state.current = null;
  state.draft = null;
  await loadAgents();
  render();
}

async function createAgent(id, template) {
  id = id.trim().toLowerCase();
  if (!id) return alert("Escribe primero un identificador (por ejemplo: tienda-ropa).");
  try {
    await api("POST", "/studio/api/agents", { id, template });
    await loadAgents();
    await openAgent(id);
  } catch (e) {
    alert(e.message);
  }
}

// ---------- the creator assistant ----------

/** What the server reports as codes, in words. */
function warningText(w) {
  if (w.code === "invented_figure") return `He quitado «${w.label}: ${w.value}»: esa cifra no estaba en lo que escribiste. Si es correcta, dímela.`;
  if (w.code === "figure_in_instructions") return `Las instrucciones dicen «${w.value}», y no lo escribiste tú: revísalo.`;
  return w.code;
}

const KIND_NAMES = { text: "texto", phone: "teléfono", email: "correo", date: "fecha", number: "número" };
const kindText = (k) => k.split(", ").map((x) => x === "optional" ? "opcional" : KIND_NAMES[x] || x).join(", ");

/** A change the server computed (codes), in words. Removals first: they are what to check. */
function changeText(c) {
  const names = { name: "el nombre", description: "la descripción", tone: "el tono", instructions: "las instrucciones", fallback: "el mensaje de emergencia" };
  switch (c.code) {
    case "fact_removed": return `Quitado el dato «${c.label}: ${c.value}»`;
    case "fact_added": return `Añadido el dato «${c.label}: ${c.value}»`;
    case "fact_changed": return `«${c.label}»: de «${c.from}» a «${c.to}»`;
    case "request_removed": return `Quitada la solicitud «${c.title}»`;
    case "request_added": return `Añadida la solicitud «${c.title}»`;
    case "field_removed": return `«${c.request}» ya no pide «${c.label}»`;
    case "field_added": return `«${c.request}» pide también «${c.label}»`;
    case "field_changed": return `«${c.request}», «${c.label}»: de ${kindText(c.from)} a ${kindText(c.to)}`;
    case "handoff": return !c.to ? "Ya no pasa conversaciones al equipo" : !c.from ? `Pasa al equipo: ${c.to}` : `Pasa al equipo: de «${c.from}» a «${c.to}»`;
    default: return names[c.code] ? `Cambiado ${names[c.code]}` : c.code;
  }
}
const isRemoval = (c) => /_removed$/.test(c.code) || (c.code === "handoff" && !c.to);

/** One message to the assistant: creates an agent (no agent open) or changes the open one. */
async function sendAssist(text) {
  state.assist.push({ who: "user", text });
  state.busy = true;
  render();
  try {
    if (state.current) await save(true); // the assistant starts from the draft as it is on screen
    const before = state.current ? deepCopy(state.draft) : null;
    const r = await api("POST", "/studio/api/assistant", { message: text, thread: state.assistThread, ...(state.current ? { agent: state.current } : {}) });
    if (!r.ok) {
      state.assist.push({ who: "sys", text: (r.reply ? r.reply + "\n\n" : "") + "No ha podido preparar el agente: " + r.errors.join(" · ") });
    } else {
      const notes = [...r.warnings.map(warningText), ...(r.questions.length ? ["Me falta saber: " + r.questions.join(" ")] : [])];
      const changes = [...r.changes.filter(isRemoval), ...r.changes.filter((c) => !isRemoval(c))]
        .map((c) => ({ text: changeText(c), removal: isRemoval(c) }));
      state.assist.push({ who: "bot", text: r.reply || (r.created ? "He preparado el agente. Revísalo y pruébalo." : "Hecho."), notes,
        changes: r.created ? null : changes });
      state.undo = r.created ? null : before;
      await loadAgents();
      await openAgent(r.id, true);
      state.message = { kind: "ok", text: r.created
        ? "El asistente ha creado este borrador. Revísalo, pruébalo a la derecha y, cuando te guste, publícalo."
        : "El asistente ha cambiado el borrador (todavía sin publicar)." };
    }
  } catch (e) {
    state.assist.push({ who: "sys", text: e.message });
  } finally {
    state.busy = false;
    render();
    const box = document.querySelector(".assist-log");
    if (box) box.scrollTop = box.scrollHeight;
  }
}

async function undoAssist() {
  if (!state.undo) return;
  state.draft = state.undo;
  state.undo = null;
  state.assist.push({ who: "sys", text: "He vuelto al borrador de antes del último cambio." });
  await save(true);
  state.message = { kind: "ok", text: "Cambio deshecho." };
  render();
}

function assistLog() {
  return h("div", { class: "assist-log" },
    ...state.assist.flatMap((m) => [
      h("div", { class: `msg ${m.who}` }, m.text),
      m.changes ? h("div", { class: "changes" },
        h("b", {}, m.changes.length ? "Cambios en el borrador (compruébalos):" : "No ha cambiado nada del borrador."),
        m.changes.length ? h("ul", {}, ...m.changes.map((c) => h("li", { class: c.removal ? "removal" : "" }, c.text))) : null) : null,
      m.notes && m.notes.length ? h("ul", { class: "notes" }, ...m.notes.map((n) => h("li", {}, n))) : null,
    ]),
    state.busy ? h("div", { class: "msg sys" }, "El asistente está escribiendo la ficha... (con Ollama, uno o dos minutos)") : null);
}

/** The card to create an agent: with the assistant, or by hand. */
function newAgentView() {
  const text = h("textarea", { rows: 8, disabled: state.busy, placeholder:
    "Ejemplo: Soy la Peluquería Lúa, en la calle Mayor 3 de Lugo. Corte 15 €, tinte 35 €, mechas 45 €. " +
    "Abrimos de lunes a viernes de 9 a 20 y los sábados de 10 a 14. Quiero que conteste dudas y pida cita: " +
    "nombre, teléfono y qué servicio quieren. Luego llamamos nosotros para confirmar. Si alguien se queja, que nos avise. Teléfono 982 000 000." });
  const go = () => { const t = text.value.trim(); if (t && !state.busy) sendAssist(t); };
  const id = h("input", { placeholder: "identificador, por ejemplo: tienda-ropa" });
  return h("div", {},
    h("div", { class: "card" },
      h("h2", {}, "Crear con el asistente"),
      h("p", { class: "hint" }, "Cuéntale tu negocio con tus palabras: qué haces, precios, horario, dirección, qué quieres que haga el agente y cuándo debe avisarte. " +
        "Él prepara la ficha; tú la revisas y la pruebas antes de publicar. No inventa datos: lo que no le digas, te lo preguntará."),
      state.assist.length ? assistLog() : null,
      text,
      h("div", { class: "actions" },
        h("button", { class: "primary", disabled: state.busy, onclick: go }, state.busy ? "Trabajando..." : "Crear con el asistente"),
        h("button", { class: "link", onclick: () => { state.creating = false; render(); } }, "Cancelar"))),
    h("div", { class: "card" },
      h("h2", {}, "O empieza tú"),
      h("label", {}, "Identificador"),
      h("p", { class: "hint" }, "Minúsculas, números y guiones. Es el nombre interno (el del widget y la API)."),
      id,
      h("div", { class: "actions" },
        h("button", { onclick: () => createAgent(id.value, "blank") }, "Ficha vacía"),
        h("button", { onclick: () => createAgent(id.value, "clinica-sonrisa") }, "Copiar el ejemplo de la clínica"))));
}

/** The assistant inside the editor: ask for a change in words. */
function assistCard() {
  const input = h("textarea", { rows: 2, disabled: state.busy, placeholder: "Pídele un cambio: «los sábados cerramos», «que pida también el correo», «más formal, de usted»..." });
  const go = () => { const t = input.value.trim(); if (t && !state.busy) sendAssist(t); };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); go(); } });
  return h("div", { class: "card assist" },
    h("h3", {}, "Asistente"),
    h("p", { class: "hint" }, "Pídele cambios con tus palabras; cambia el borrador y tú decides si publicarlo."),
    state.assist.length ? assistLog() : null,
    h("div", { class: "row mt" }, input, h("button", { class: "fit primary", disabled: state.busy, onclick: go }, "Pedir cambio")),
    state.undo && !state.busy ? h("div", { class: "actions" }, h("button", { onclick: undoAssist }, "Deshacer el último cambio")) : null);
}

async function sendTry(text) {
  state.chat.push({ who: "user", text });
  state.busy = true;
  render();
  try {
    await save(true); // the test always uses the draft as it is on screen
    const r = await api("POST", `/studio/api/agents/${state.current}/try`, { message: text, thread: state.thread });
    if (!r.ok) state.chat.push({ who: "sys", text: "El borrador tiene errores: " + r.errors.join(" · ") });
    else if (r.text) state.chat.push({ who: "bot", text: r.text, tools: r.tools });
    else state.chat.push({ who: "sys", text: `La conversación terminó en "${r.status}". ${r.error || ""}`, tools: r.tools });
  } catch (e) {
    state.chat.push({ who: "sys", text: e.message });
  } finally {
    state.busy = false;
    render();
    const box = document.querySelector(".chat");
    if (box) box.scrollTop = box.scrollHeight;
  }
}

// ---------- editor pieces ----------

/** A text field bound to obj[key]. Typing updates the draft without redrawing the page. */
function field(labelText, obj, key, o = {}) {
  const attrs = { value: obj[key] ?? "", oninput: (e) => { obj[key] = o.number ? Number(e.target.value) : e.target.value; } };
  const input = o.textarea ? h("textarea", { ...attrs, rows: o.rows || 4 }) : h("input", { ...attrs, placeholder: o.placeholder });
  return h("div", {}, labelText ? h("label", {}, labelText) : null, o.hint ? h("p", { class: "hint" }, o.hint) : null, input);
}

function blockEditor(b, i) {
  const remove = () => { state.draft.blocks.splice(i, 1); render(); };
  const body = [];
  if (b.type === "facts") {
    b.items ||= [];
    body.push(h("p", { class: "hint" }, "La única fuente para estas cifras: el agente no puede dar un precio que no esté aquí."));
    b.items.forEach((it, j) => body.push(h("div", { class: "row" },
      h("input", { value: it.label, placeholder: "Qué (Limpieza)", oninput: (e) => { it.label = e.target.value; } }),
      h("input", { value: it.value, placeholder: "Valor (60 €)", oninput: (e) => { it.value = e.target.value; } }),
      h("button", { class: "fit danger", title: "Quitar", onclick: () => { b.items.splice(j, 1); render(); } }, "×"))));
    body.push(h("button", { onclick: () => { b.items.push({ label: "", value: "" }); render(); } }, "+ Añadir dato"));
  } else if (b.type === "knowledge") {
    b.documents ||= [];
    body.push(h("p", { class: "hint" }, "Textos en los que el agente busca antes de contestar (preguntas frecuentes, normas...)."));
    b.documents.forEach((d, j) => body.push(h("div", { class: "block" },
      h("div", { class: "row" },
        h("input", { value: d.name, placeholder: "Nombre del documento", oninput: (e) => { d.name = e.target.value; } }),
        h("button", { class: "fit danger", onclick: () => { b.documents.splice(j, 1); render(); } }, "Quitar")),
      h("textarea", { rows: 6, value: d.text, oninput: (e) => { d.text = e.target.value; } }))));
    const file = h("input", { type: "file", accept: ".txt,.md,text/plain", onchange: async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      b.documents.push({ name: f.name, text: await f.text() });
      render();
    } });
    body.push(h("div", { class: "row" },
      h("button", { class: "fit", onclick: () => { b.documents.push({ name: "", text: "" }); render(); } }, "+ Escribir documento"),
      h("span", { class: "fit hint" }, "o subir un .txt:"), file));
  } else if (b.type === "collect") {
    b.fields ||= [];
    body.push(field("Para qué sirve", b, "purpose", { hint: "Ejemplo: pedir cita; el equipo llama para confirmar." }));
    body.push(h("label", {}, "Datos que pide"));
    b.fields.forEach((f, j) => body.push(h("div", { class: "row" },
      h("input", { value: f.label, placeholder: "Etiqueta (Teléfono)", oninput: (e) => { f.label = e.target.value; } }),
      h("input", { value: f.name, placeholder: "nombre_interno", oninput: (e) => { f.name = e.target.value; } }),
      h("select", { onchange: (e) => { f.kind = e.target.value; } },
        ...["text", "phone", "email", "date", "number"].map((k) => h("option", { value: k, selected: f.kind === k ? "" : null },
          { text: "texto", phone: "teléfono", email: "correo", date: "fecha", number: "número" }[k]))),
      h("label", { class: "fit" }, h("input", { type: "checkbox", checked: f.required !== false, onchange: (e) => { f.required = e.target.checked; } }), " obligatorio"),
      h("button", { class: "fit danger", onclick: () => { b.fields.splice(j, 1); render(); } }, "×"))));
    body.push(h("button", { onclick: () => { b.fields.push({ name: "", label: "", kind: "text", required: true }); render(); } }, "+ Añadir dato"));
  } else if (b.type === "handoff") {
    body.push(field("Cuándo pasar la conversación a una persona", b, "when", { textarea: true, rows: 2, hint: "Ejemplo: urgencias, quejas o si el cliente pide hablar con alguien." }));
  }
  return h("div", { class: "block" },
    h("div", { class: "head" },
      h("span", { class: "kind" }, BLOCK_NAMES[b.type] || b.type),
      h("span", { class: "grow" }),
      h("button", { class: "danger", onclick: remove }, "Quitar bloque")),
    h("div", { class: "row" }, field("Título", b, "title"), field("Identificador", b, "id", { hint: "minúsculas y guiones" })),
    ...body);
}

function addBlock(type) {
  const n = state.draft.blocks.filter((b) => b.type === type).length + 1;
  const id = { facts: "datos", knowledge: "documentos", collect: "solicitud", handoff: "equipo" }[type] + (n > 1 ? `-${n}` : "");
  const base = { type, id, title: BLOCK_NAMES[type] };
  if (type === "facts") base.items = [{ label: "", value: "" }];
  if (type === "knowledge") base.documents = [];
  if (type === "collect") Object.assign(base, { purpose: "", fields: [{ name: "nombre", label: "Nombre", kind: "text", required: true }, { name: "telefono", label: "Teléfono", kind: "phone", required: true }] });
  if (type === "handoff") base.when = "";
  state.draft.blocks.push(base);
  render();
}

function editorView() {
  const d = state.draft;
  d.blocks ||= [];
  d.guard ||= { fallback: "" };
  d.guard.rules ||= [...ALL_RULES];
  const row = state.agents.find((a) => a.id === state.current);
  const status = !row?.published ? h("span", { class: "badge off" }, "sin publicar")
    : row.changed ? h("span", { class: "badge warn" }, `publicado v${state.version} · hay cambios sin publicar`)
    : h("span", { class: "badge ok" }, `publicado v${state.version}`);

  const msg = state.message && (state.message.kind === "ok"
    ? h("div", { class: "notice" }, state.message.text)
    : h("div", { class: "errors" }, state.message.text, state.message.list ? h("ul", {}, ...state.message.list.map((e) => h("li", {}, e))) : null));

  return h("div", {},
    h("div", { class: "card" },
      h("h2", {}, d.name || state.current, status),
      msg),
    assistCard(),
    h("div", { class: "card" },
      h("h3", {}, "1. Quién es"),
      h("div", { class: "row" }, field("Nombre", d, "name"), field("Tono", d, "tone", { placeholder: "Cercano, de tú, frases cortas" })),
      field("Descripción", d, "description", { placeholder: "el asistente del chat de la web de..." }),
      field("Instrucciones", d, "instructions", { textarea: true, rows: 6, hint: "Con tus palabras: para qué sirve, qué hace y qué NO debe hacer nunca." }),
      h("label", {}, h("input", { type: "checkbox", checked: d.public !== false, onchange: (e) => { d.public = e.target.checked; } }),
        " Público (cualquiera puede escribirle, como en el chat de una web)")),
    h("div", { class: "card" },
      h("h3", {}, "2. Qué puede usar (bloques)"),
      d.blocks.length ? null : h("p", { class: "hint" }, "Sin bloques solo puede charlar: no dará datos de tu negocio."),
      ...d.blocks.map(blockEditor),
      h("div", { class: "actions" }, ...Object.keys(BLOCK_NAMES).map((t) => h("button", { onclick: () => addBlock(t) }, "+ " + BLOCK_NAMES[t])))),
    h("div", { class: "card" },
      h("h3", {}, "3. Reglas del guardián"),
      h("p", { class: "hint" }, "Se comprueban en código antes de que el cliente vea cada respuesta. Recomendado: todas."),
      ...ALL_RULES.map((r) => h("label", {}, h("input", { type: "checkbox", checked: d.guard.rules.includes(r), onchange: (e) => {
        d.guard.rules = e.target.checked ? [...new Set([...d.guard.rules, r])] : d.guard.rules.filter((x) => x !== r);
      } }), " ", RULE_NAMES[r])),
      field("Mensaje de emergencia", d.guard, "fallback", { hint: "Lo que ve el cliente si el agente no consigue una respuesta correcta." })),
    h("div", { class: "card" },
      h("div", { class: "actions" },
        h("button", { onclick: () => save(false) }, "Guardar borrador"),
        h("button", { class: "primary", disabled: state.busy, onclick: publish }, state.busy ? "Trabajando..." : "Publicar"),
        h("button", { onclick: () => { state.showJson = !state.showJson; render(); } }, state.showJson ? "Ocultar ficha" : "Ver la ficha (JSON)"),
        h("button", { class: "danger", onclick: removeAgent }, "Borrar agente")),
      state.showJson ? h("pre", {}, JSON.stringify(d, null, 2)) : null,
      row?.published ? h("div", {},
        h("label", {}, "Ponerlo en tu web"),
        h("p", { class: "hint" }, "Crea una clave para tu web (en la consola, con Kipora parado) y pega en tu página la línea que te da:"),
        h("pre", {}, `npx kipora key widget --agent ${state.current} --origin https://tu-web.com`)) : null));
}

function tryView() {
  const input = h("input", { placeholder: "Escribe como un cliente...", disabled: state.busy });
  const send = () => { const t = input.value.trim(); if (t && !state.busy) sendTry(t); };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") send(); });
  if (state.chat.length) setTimeout(() => input.focus({ preventScroll: true }), 0);
  return h("div", { class: "card" },
    h("h2", {}, "Probar"),
    h("p", { class: "hint" }, "Habla con el borrador tal como está en pantalla. Lo que guarde aparece en la Bandeja marcado como prueba."),
    h("div", { class: "chat" },
      state.chat.length ? null : h("div", { class: "empty" }, "Escribe abajo para empezar."),
      ...state.chat.flatMap((m) => [
        h("div", { class: `msg ${m.who}` }, m.text),
        m.tools && m.tools.length ? h("div", { class: "tools" }, "Usó: " + m.tools.map((t) => t.tool + (t.outcome === "executed" ? "" : ` (${t.outcome})`)).join(", ")) : null,
      ]),
      state.busy ? h("div", { class: "msg sys" }, "Pensando... (con Ollama puede tardar)") : null),
    h("div", { class: "row mt" }, input, h("button", { class: "fit primary", onclick: send, disabled: state.busy }, "Enviar")),
    h("div", { class: "actions" }, h("button", { class: "link", onclick: () => { state.chat = []; state.thread = newThread(); render(); } }, "Nueva conversación")));
}

function agentsView() {
  const list = h("div", { class: "card list" },
    h("h2", {}, "Agentes"),
    ...state.agents.map((a) => h("button", { class: a.id === state.current ? "on" : "", onclick: () => openAgent(a.id) },
      a.name, h("br"), h("span", { class: "hint" }, a.id),
      a.published ? h("span", { class: `badge ${a.changed ? "warn" : "ok"}` }, a.changed ? "cambios" : "publicado") : h("span", { class: "badge off" }, "borrador"))),
    h("button", { class: "primary", onclick: () => {
      Object.assign(state, { creating: true, current: null, draft: null, assist: [], assistThread: newThread(), undo: null, message: null });
      render();
    } }, "+ Nuevo agente"));
  if (state.creating) return h("main", {}, list, newAgentView(), h("div"));
  if (!state.current) return h("main", {}, list, h("div", { class: "card empty" }, "Elige un agente o crea uno nuevo."), h("div"));
  return h("main", {}, list, editorView(), tryView());
}

async function inboxView() {
  const wrap = h("main", { class: "single" }, h("div", { class: "card" }, h("div", { class: "empty" }, "Cargando...")));
  const items = await api("GET", "/studio/api/inbox?status=all");
  const done = async (it, status) => { await api("POST", `/studio/api/inbox/${it.id}`, { status }); render(); };
  const describe = (it) => it.kind === "handoff"
    ? h("div", {}, it.data.summary)
    : h("div", {}, ...Object.entries(it.data).map(([k, v]) => h("div", {}, h("b", {}, (k === "reference" ? "referencia" : k) + ": "), String(v))));
  wrap.replaceChildren(h("div", { class: "card" },
    h("h2", {}, "Bandeja"),
    h("p", { class: "hint" }, "Lo que tus agentes han recogido o han pasado al equipo."),
    items.length ? h("table", {},
      h("tr", {}, h("th", {}, "Fecha"), h("th", {}, "Agente"), h("th", {}, "Qué"), h("th", {}, "Datos"), h("th", {}, "")),
      ...items.map((it) => h("tr", {},
        h("td", {}, new Date(it.createdAt).toLocaleString("es-ES")),
        h("td", {}, it.agent, it.test ? h("span", { class: "badge off" }, "prueba") : null),
        h("td", {}, it.kind === "handoff" ? "Pasar al equipo" : it.title),
        h("td", {}, describe(it)),
        h("td", {}, it.status === "open"
          ? h("button", { onclick: () => done(it, "done") }, "Hecho")
          : h("button", { class: "link", onclick: () => done(it, "open") }, "Reabrir"))))) : h("div", { class: "empty" }, "Nada por ahora.")));
  return wrap;
}

// ---------- webhooks ("Avisos") ----------

const EVENT_NAMES = {
  "request.created": "Una solicitud nueva (cita, pedido...)",
  "handoff.created": "Un aviso al equipo (queja, urgencia...)",
  "agent.published": "Se ha publicado un agente",
  ping: "Prueba",
};
const DELIVERY_NAMES = { ok: "entregado", pending: "pendiente", failed: "fallido" };

async function webhooksView() {
  const hooks = await api("GET", "/studio/api/webhooks");
  const url = h("input", { placeholder: "https://tu-crm.com/kipora", autocomplete: "off" });
  const desc = h("input", { placeholder: "Para qué es (opcional): mi CRM, Zapier..." });
  const checks = Object.fromEntries((state.info?.webhookEvents || []).map((e) => [e, h("input", { type: "checkbox", checked: e !== "agent.published" })]));
  const errorBox = h("div");

  const create = async () => {
    const events = Object.keys(checks).filter((e) => checks[e].checked);
    try {
      const r = await api("POST", "/studio/api/webhooks", { url: url.value.trim(), events, description: desc.value });
      if (r.secret) {
        state.newSecret = { id: r.id, secret: r.secret };
        render();
      } else errorBox.replaceChildren(h("div", { class: "errors" }, r.message || "No se pudo crear."));
    } catch (e) {
      errorBox.replaceChildren(h("div", { class: "errors" }, e.message));
    }
  };
  const act = async (method, path, body) => {
    try { await api(method, path, body); } catch (e) { alert(e.message); }
    render();
  };

  const secretBox = state.newSecret && h("div", { class: "notice" },
    h("b", {}, "Copia ahora el secreto de este aviso. No se volverá a mostrar:"),
    h("pre", {}, state.newSecret.secret),
    h("p", { class: "hint" }, "Tu sistema lo usa para comprobar que cada aviso viene de verdad de Kipora (cabecera Kipora-Signature)."),
    h("button", { onclick: () => { state.newSecret = null; render(); } }, "Ya lo he copiado"));

  const list = hooks.length ? h("table", {},
    h("tr", {}, h("th", {}, "Dirección"), h("th", {}, "Avisa de"), h("th", {}, "Últimos envíos"), h("th", {}, "")),
    ...hooks.map((w) => h("tr", {},
      h("td", {}, h("code", {}, w.url), w.description ? h("div", { class: "hint" }, w.description) : null,
        w.active ? null : h("span", { class: "badge off" }, "pausado")),
      h("td", {}, ...w.events.map((e) => h("div", {}, EVENT_NAMES[e] || e))),
      h("td", {},
        h("span", { class: "badge ok" }, `${w.recent.ok} bien`),
        w.recent.pending ? h("span", { class: "badge warn" }, `${w.recent.pending} pendientes`) : null,
        w.recent.failed ? h("span", { class: "badge bad" }, `${w.recent.failed} fallidos`) : null),
      h("td", {}, h("div", { class: "actions" },
        h("button", { onclick: () => act("POST", `/studio/api/webhooks/${w.id}/test`) }, "Enviar prueba"),
        h("button", { onclick: () => { state.openHook = state.openHook === w.id ? null : w.id; render(); } }, state.openHook === w.id ? "Ocultar envíos" : "Ver envíos"),
        h("button", { onclick: () => act("POST", `/studio/api/webhooks/${w.id}/active`, { active: !w.active }) }, w.active ? "Pausar" : "Reanudar"),
        h("button", { class: "danger", onclick: () => confirm("¿Borrar este aviso? Sus envíos pendientes no se mandarán.") && act("DELETE", `/studio/api/webhooks/${w.id}`) }, "Borrar")))))) :
    h("div", { class: "empty" }, "Todavía no hay avisos.");

  let deliveries = null;
  if (state.openHook && hooks.some((w) => w.id === state.openHook)) {
    const ds = await api("GET", `/studio/api/webhooks/${state.openHook}/deliveries`);
    deliveries = h("div", { class: "card" },
      h("div", { class: "head-row" }, h("h2", {}, "Últimos envíos"), h("button", { onclick: () => render() }, "Actualizar")),
      h("p", { class: "hint" }, "Si tu sistema falla, Kipora lo reintenta solo: a los 10 s, 1 min, 5 min, 30 min, 2 h y 6 h."),
      ds.length ? h("table", {},
        h("tr", {}, h("th", {}, "Fecha"), h("th", {}, "Qué"), h("th", {}, "Estado"), h("th", {}, "Intentos"), h("th", {}, "Respuesta"), h("th", {}, "")),
        ...ds.map((d) => h("tr", {},
          h("td", {}, new Date(d.createdAt).toLocaleString("es-ES")),
          h("td", {}, EVENT_NAMES[d.type] || d.type),
          h("td", {}, h("span", { class: `badge ${d.status === "ok" ? "ok" : d.status === "failed" ? "bad" : "warn"}` }, DELIVERY_NAMES[d.status])),
          h("td", {}, String(d.attempts)),
          h("td", {}, d.lastError || (d.lastStatus ? `HTTP ${d.lastStatus}` : "")),
          h("td", {}, d.status === "ok" ? null : h("button", { onclick: () => act("POST", `/studio/api/deliveries/${d.id}/retry`) }, "Reintentar ya"))))) :
        h("div", { class: "empty" }, "Nada enviado todavía."));
  }

  return h("main", { class: "single" },
    h("div", { class: "card" },
      h("h2", {}, "Avisos a tus sistemas (webhooks)"),
      h("p", { class: "hint" }, "Cuando pase algo, Kipora lo envía a la dirección que digas: tu CRM, tu agenda, Zapier... Cada aviso va firmado."),
      secretBox,
      list),
    deliveries,
    h("div", { class: "card" },
      h("h2", {}, "Nuevo aviso"),
      h("label", {}, "Dirección que recibe los avisos"),
      h("p", { class: "hint" }, "Debe empezar por https:// (o http://localhost para hacer pruebas en tu ordenador)."),
      url,
      h("label", {}, "Para qué es"),
      desc,
      h("label", {}, "Avisar cuando..."),
      ...Object.entries(checks).map(([e, box]) => h("label", {}, box, " ", EVENT_NAMES[e] || e)),
      errorBox,
      h("div", { class: "actions" }, h("button", { class: "primary", onclick: create }, "Crear aviso"))));
}

// ---------- page ----------

async function render(reason) {
  const app = document.getElementById("app");
  if (!state.key) return app.replaceChildren(loginView(reason));
  const tab = (id, text) => h("button", { class: state.view === id ? "on" : "", onclick: () => { state.view = id; render(); } }, text);
  const header = h("header", {},
    h("h1", {}, "Kipora Studio"),
    h("nav", {}, tab("agents", "Agentes"), tab("inbox", "Bandeja"), tab("webhooks", "Avisos"), tab("projects", "Projects")),
    h("span", { class: "grow" }),
    h("span", { class: "who" }, state.info ? "Modelos: " + state.info.models.join(" → ") +
      (state.info.creatorModels && state.info.creatorModels.join() !== state.info.models.join() ? " · Asistente: " + state.info.creatorModels.join(" → ") : "") : ""),
    h("button", { onclick: () => logout() }, "Salir"));
  const body = state.view === "inbox" ? await inboxView() : state.view === "webhooks" ? await webhooksView()
    : state.view === "projects" ? await projectsView() : agentsView();
  app.replaceChildren(header, body);
}

(async () => {
  if (state.key) {
    try {
      state.info = await api("GET", "/studio/api/info");
      await loadAgents();
    } catch {
      return;
    }
  }
  render();
})();

// ---------- Kipora Forge: projects (APIs and CRMs generated from a forge.json) ----------
// This tab is in English: the product is moving to English.

const pj = {
  list: [],
  current: null,      // id of the open project
  data: null,         // GET /projects/:id
  formText: "",       // the forge.json being edited, as text
  creating: false,
  assist: [],         // [{ who, text, notes?, changes? }]
  thread: null,
  busy: false,
  plan: null,         // the last preview of changes
  verify: true,
  poll: null,
};

const DIFF_TEXT = {
  entity_added: (c) => `New entity ${c.entity}`,
  entity_removed: (c) => `Removed entity ${c.entity}`,
  field_added: (c) => `${c.entity}: new field ${c.field}`,
  field_removed: (c) => `${c.entity}: removed field ${c.field}`,
  field_changed: (c) => `${c.entity}.${c.field}: ${c.from} → ${c.to}`,
  relation_added: (c) => `${c.entity} now points at ${c.target}`,
  relation_removed: (c) => `${c.entity} no longer points at ${c.target}`,
  role_added: (c) => `New role ${c.role}`,
  role_removed: (c) => `Removed role ${c.role}`,
  access_changed: (c) => `${c.entity}: who may do what changed`,
};
const isDrop = (c) => /_removed$/.test(c.code);

async function loadProjects() {
  pj.list = await api("GET", "/studio/api/projects");
}

async function openProject(id, keepAssistant) {
  pj.current = id;
  pj.creating = false;
  pj.data = await api("GET", `/studio/api/projects/${id}`);
  pj.formText = JSON.stringify(pj.data.form, null, 2);
  if (!keepAssistant) Object.assign(pj, { assist: [], thread: newThread(), plan: null });
  if (pj.data.run && pj.data.run.running) watchRun();
  render();
}

async function saveProject(silent) {
  let form;
  try {
    form = JSON.parse(pj.formText);
  } catch (e) {
    if (!silent) alert("forge.json is not valid JSON: " + e.message);
    return false;
  }
  const r = await api("PUT", `/studio/api/projects/${pj.current}`, { form });
  pj.data = { ...pj.data, form, check: r.check };
  if (!silent) render();
  return true;
}

async function sendForgeAssist(text) {
  pj.assist.push({ who: "user", text });
  pj.busy = true;
  render();
  try {
    if (pj.current && !(await saveProject(true))) throw new Error("Fix forge.json first: it is not valid JSON.");
    const r = await api("POST", "/studio/api/forge/assistant", { message: text, thread: pj.thread, ...(pj.current ? { project: pj.current } : {}) });
    if (!r.ok) {
      pj.assist.push({ who: "sys", text: (r.reply ? r.reply + "\n\n" : "") + "No schema could be prepared: " + r.errors.join(" · ") });
    } else {
      const notes = [...r.warnings.map((w) => w.message), ...(r.questions.length ? ["Questions: " + r.questions.join(" ")] : [])];
      const changes = [...r.changes.filter(isDrop), ...r.changes.filter((c) => !isDrop(c))]
        .map((c) => ({ text: (DIFF_TEXT[c.code] || ((x) => x.code))(c), removal: isDrop(c) }));
      pj.assist.push({ who: "bot", text: r.reply || "Done.", notes, changes: r.created ? null : changes });
      await loadProjects();
      await openProject(r.id, true);
    }
  } catch (e) {
    pj.assist.push({ who: "sys", text: e.message });
  } finally {
    pj.busy = false;
    render();
  }
}

async function previewChanges() {
  if (!(await saveProject(true))) return;
  pj.busy = true;
  render();
  try {
    pj.plan = await api("POST", `/studio/api/projects/${pj.current}/plan`);
  } catch (e) {
    pj.plan = { ok: false, message: e.message, changes: [] };
  } finally {
    pj.busy = false;
    render();
  }
}

async function generateProject() {
  if (!(await saveProject(true))) return;
  const r = await api("POST", `/studio/api/projects/${pj.current}/generate`, { verify: pj.verify });
  if (r.ok === false) {
    pj.plan = { ok: false, message: "The schema has errors: fix them first.", changes: [] };
    return render();
  }
  pj.plan = null;
  watchRun();
  await openProject(pj.current, true);
}

/** While a generation runs, refresh the project every 2 seconds. */
function watchRun() {
  if (pj.poll) return;
  pj.poll = setInterval(async () => {
    if (state.view !== "projects" || !pj.current) return;
    const id = pj.current;
    const data = await api("GET", `/studio/api/projects/${id}`).catch(() => null);
    if (!data || pj.current !== id) return;
    pj.data = { ...pj.data, run: data.run, generated: data.generated, lastRun: data.lastRun };
    if (!data.run || !data.run.running) {
      clearInterval(pj.poll);
      pj.poll = null;
      await loadProjects();
    }
    render();
  }, 2000);
}

function projectAssistLog() {
  return h("div", { class: "assist-log" },
    ...pj.assist.flatMap((m) => [
      h("div", { class: `msg ${m.who}` }, m.text),
      m.changes ? h("div", { class: "changes" },
        h("b", {}, m.changes.length ? "What changed (check it):" : "Nothing changed."),
        m.changes.length ? h("ul", {}, ...m.changes.map((c) => h("li", { class: c.removal ? "removal" : "" }, c.text))) : null) : null,
      m.notes && m.notes.length ? h("ul", { class: "notes" }, ...m.notes.map((n) => h("li", {}, n))) : null,
    ]),
    pj.busy ? h("div", { class: "msg sys" }, "Working... (with a local model, about a minute)") : null);
}

function newProjectView() {
  const text = h("textarea", { rows: 9, disabled: pj.busy, placeholder:
    "Example: I sell and install kitchens. We keep customers (name, phone, email, address), quotes with an amount in EUR, " +
    "a status (draft, sent, accepted, rejected) and a valid-until date, and installations with a date and the fitter who does it. " +
    "Fitters can see installations but only the admin deletes anything." });
  const go = () => { const t = text.value.trim(); if (t && !pj.busy) sendForgeAssist(t); };
  const id = h("input", { placeholder: "project id, for example: kitchen-crm" });
  const blank = async () => {
    try {
      await api("POST", "/studio/api/projects", { id: id.value.trim() });
      await loadProjects();
      await openProject(id.value.trim());
    } catch (e) { alert(e.message); }
  };
  return h("div", {},
    h("div", { class: "card" },
      h("h2", {}, "Describe it to the assistant"),
      h("p", { class: "hint" }, "Tell it, in your own words and in any language, what your business keeps track of and who may do what. " +
        "It drafts the schema; the code checks it; you review it and generate the API when you are happy."),
      pj.assist.length ? projectAssistLog() : null,
      text,
      h("div", { class: "actions" },
        h("button", { class: "primary", disabled: pj.busy, onclick: go }, pj.busy ? "Working..." : "Create with the assistant"),
        h("button", { class: "link", onclick: () => { pj.creating = false; render(); } }, "Cancel"))),
    h("div", { class: "card" },
      h("h2", {}, "Or start from an empty schema"),
      h("p", { class: "hint" }, "Lower-case letters, digits and dashes. It is also the folder's name."),
      id,
      h("div", { class: "actions" }, h("button", { onclick: blank }, "Empty schema"))));
}

function issuesView(check) {
  if (!check) return null;
  const errors = check.issues.filter((i) => i.severity === "error");
  const warnings = check.issues.filter((i) => i.severity === "warning");
  return h("div", {},
    errors.length ? h("div", { class: "errors" }, h("b", {}, `${errors.length} error(s): nothing can be generated until they are fixed.`),
      h("ul", {}, ...errors.map((i) => h("li", {}, `${i.path}: ${i.message}`)))) : h("div", { class: "notice" }, "The schema is valid."),
    warnings.length ? h("ul", { class: "notes" }, ...warnings.map((i) => h("li", {}, i.message))) : null);
}

function entitiesView(summary) {
  if (!summary || !summary.entities.length) return h("p", { class: "hint" }, "No entities yet.");
  return h("div", {}, ...summary.entities.map((e) => h("div", { class: "block" },
    h("div", { class: "head" }, h("span", { class: "kind" }, e.module), h("b", {}, e.name), h("span", { class: "hint grow" }, " " + e.route),
      e.personalData ? h("span", { class: "badge warn" }, "personal data") : null),
    h("table", {},
      h("tr", {}, h("th", {}, "Field"), h("th", {}, "Kind"), h("th", {}, "C# type"), h("th", {}, "")),
      ...e.fields.map((f) => h("tr", {}, h("td", {}, f.name), h("td", {}, f.kind), h("td", {}, h("code", {}, f.type)),
        h("td", {}, f.required ? h("span", { class: "badge ok" }, "required") : null, f.unique ? h("span", { class: "badge off" }, "unique") : null))),
      ...e.relations.map((r) => h("tr", {}, h("td", {}, r.name), h("td", {}, "→ " + r.target), h("td", {}, h("code", {}, r.required ? "Guid" : "Guid?")),
        h("td", {}, h("span", { class: "badge off" }, "on delete: " + r.onDelete))))),
    h("p", { class: "hint" }, `Read: ${e.access.read} · Write: ${e.access.write} · Delete: ${e.access.delete}`))));
}

function projectEditorView() {
  const d = pj.data;
  const input = h("textarea", { rows: 2, disabled: pj.busy, placeholder: "Ask for a change: \"quotes need a valid-until date\", \"add a Supplier entity\"..." });
  const go = () => { const t = input.value.trim(); if (t && !pj.busy) sendForgeAssist(t); };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); go(); } });
  const json = h("textarea", { rows: 18, spellcheck: "false", class: "mono", value: pj.formText, oninput: (e) => { pj.formText = e.target.value; } });
  return h("div", {},
    h("div", { class: "card" },
      h("div", { class: "head-row" }, h("h2", {}, (d.form && d.form.project) || d.id),
        d.generated ? h("span", { class: "badge ok" }, "generated") : h("span", { class: "badge off" }, "not generated yet")),
      h("p", { class: "hint" }, "Folder: ", h("code", {}, d.folder)),
      issuesView(d.check)),
    h("div", { class: "card assist mt" },
      h("h3", {}, "Assistant"),
      pj.assist.length ? projectAssistLog() : h("p", { class: "hint" }, "Ask for changes in your own words. It changes the schema; nothing is generated until you press Generate."),
      h("div", { class: "row mt" }, input, h("button", { class: "fit primary", disabled: pj.busy, onclick: go }, "Ask"))),
    h("div", { class: "card mt" }, h("h2", {}, "Entities"), entitiesView(d.check && d.check.summary)),
    h("div", { class: "card mt" },
      h("h2", {}, "forge.json"),
      h("p", { class: "hint" }, "The schema itself. You can edit it by hand; Save checks it again."),
      json,
      h("div", { class: "actions" },
        h("button", { class: "primary", onclick: () => saveProject(false) }, "Save"),
        h("button", { class: "danger", onclick: async () => {
          if (!confirm(`Remove "${d.id}" from Studio? Its folder and the generated code stay on disk.`)) return;
          await api("DELETE", `/studio/api/projects/${d.id}`);
          pj.current = null;
          await loadProjects();
          render();
        } }, "Remove from Studio"))));
}

const ACTION_BADGE = { create: "ok", update: "warn", delete: "bad", conflict: "bad", unchanged: "off" };

function changesList(changes) {
  const shown = changes.filter((c) => c.action !== "unchanged");
  if (!shown.length) return h("p", { class: "hint" }, "Nothing to change: the project is up to date.");
  return h("table", {}, ...shown.map((c) => h("tr", {},
    h("td", {}, h("span", { class: `badge ${ACTION_BADGE[c.action] || "off"}` }, c.action)),
    h("td", {}, h("code", {}, c.path), c.reason ? h("div", { class: "hint" }, c.reason) : null))));
}

function generateView() {
  const d = pj.data;
  const run = d.run;
  const valid = d.check && d.check.ok;
  const result = run && !run.running && run.result;
  return h("div", { class: "card" },
    h("h2", {}, "Generate"),
    h("p", { class: "hint" }, d.generated
      ? "Updates the project: files Forge wrote and you never touched are rewritten; files you changed by hand are left alone and listed as conflicts. A database migration is added when needed."
      : "Creates the project in its folder from your boilerplate, with a database migration and tests for every entity."),
    h("label", {}, h("input", { type: "checkbox", checked: pj.verify, onchange: (e) => { pj.verify = e.target.checked; } }),
      " Build it and run its tests afterwards (needs Docker)"),
    h("div", { class: "actions" },
      h("button", { disabled: pj.busy || !valid || (run && run.running), onclick: previewChanges }, "Preview changes"),
      h("button", { class: "primary", disabled: !valid || (run && run.running), onclick: generateProject }, run && run.running ? "Generating..." : "Generate")),
    pj.plan ? h("div", { class: "mt" }, h("h3", {}, "If you generate now"),
      pj.plan.message ? h("p", { class: "hint" }, pj.plan.message) : null,
      // the first time there is no list: the whole boilerplate is copied
      d.generated ? changesList(pj.plan.changes || []) : null) : null,
    run && run.running ? h("div", { class: "mt" }, h("h3", {}, "Working..."), h("pre", {}, run.log.join("\n") || "Starting...")) : null,
    result ? h("div", { class: "mt" },
      h("div", { class: result.ok ? "notice" : "errors" },
        result.ok ? (result.verify ? "Generated, built and tested: everything passed." : "Generated.") : (result.message || "It failed.")),
      result.conflicts ? h("div", { class: "errors" }, `${result.conflicts} file(s) changed by hand were left as they are. Look at them below.`) : null,
      result.migration && result.migration.file ? h("p", { class: "hint" }, "Database migration: ", h("code", {}, result.migration.file)) : null,
      changesList(result.changes || []),
      result.migration && result.migration.output ? h("pre", {}, result.migration.output) : null,
      result.verify ? h("pre", {}, result.verify.output) : null) : null,
    !run && d.lastRun ? h("p", { class: "hint mt" }, `Last generated ${new Date(d.lastRun.at).toLocaleString()}: ${d.lastRun.ok ? "OK" : "failed"}` +
      (d.lastRun.tests ? `, tests ${d.lastRun.tests}` : "")) : null);
}

async function projectsView() {
  if (!state.info || !state.info.forge || !state.info.forge.enabled) {
    return h("main", { class: "single" }, h("div", { class: "card" },
      h("h2", {}, "Projects (Kipora Forge)"),
      h("p", {}, "Projects are off on this server. To turn them on, set in the .env next to Kipora:"),
      h("pre", {}, "KIPORA_FORGE_ROOT=C:/Source/NewApps\nKIPORA_FORGE_BASES=lear-api=C:/Source/MyProjects/Kundkollen"),
      h("p", { class: "hint" }, "The first is the only folder where Studio may create projects; the second, your boilerplates. Then restart Kipora.")));
  }
  await loadProjects();
  const list = h("div", { class: "card list" },
    h("h2", {}, "Projects"),
    ...pj.list.map((p) => h("button", { class: p.id === pj.current ? "on" : "", onclick: () => openProject(p.id) },
      p.name, h("br"), h("span", { class: "hint" }, `${p.id} · ${p.entities} entities`),
      p.running ? h("span", { class: "badge warn" }, "generating") : p.generated ? h("span", { class: "badge ok" }, "generated") : h("span", { class: "badge off" }, "draft"))),
    h("button", { class: "primary", onclick: () => { Object.assign(pj, { creating: true, current: null, data: null, assist: [], thread: newThread(), plan: null }); render(); } }, "+ New project"),
    h("p", { class: "hint mt" }, "Folder: ", h("code", {}, state.info.forge.root)));
  if (pj.creating) return h("main", {}, list, newProjectView(), h("div"));
  if (!pj.current || !pj.data) return h("main", {}, list, h("div", { class: "card empty" }, "Open a project or create a new one."), h("div"));
  return h("main", {}, list, projectEditorView(), generateView());
}
