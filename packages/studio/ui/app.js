// Kipora Studio: the page. Plain JavaScript, no build step.
// Every text the server or the model sends is put in the page with textContent: it is never read as HTML.
"use strict";

const KEY_STORE = "kipora.studio.key";
const state = {
  key: sessionStorage.getItem(KEY_STORE),
  view: "agents",       // "agents" | "inbox" | "webhooks" | "projects"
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
    logout("That key is not this Studio's admin key. Use the one in kipora-data/admin-key.txt of the folder where you started Kipora (FORGE_API_KEY is for your generated API, not for Studio). Changed it with \"npx kipora key rotate\"? Restart Kipora.");
    throw new Error("unauthorized");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok && res.status !== 422) throw new Error(data.message || `Error ${res.status}`);
  return data;
}

const newThread = () => crypto.randomUUID();
const deepCopy = (v) => JSON.parse(JSON.stringify(v));
const BLOCK_NAMES = { facts: "Fixed facts", knowledge: "Documents", collect: "Collect details", handoff: "Hand over to the team" };
const RULE_NAMES = {
  figures_from_tools: "Figures only from its data (prices, hours, phone numbers)",
  no_claims_without_tool: "Never say something was saved or passed to the team without doing it",
  no_tool_talk: "Never talk about \"tools\" with the customer",
  consult_before_answering: "Look at its data before answering a question",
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
      if (e.message !== "unauthorized") render("Could not connect: " + e.message);
    }
  };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
  return h("div", { class: "card login" },
    h("h2", {}, "Kipora Studio"),
    h("p", {}, "Paste your admin key. ", h("code", {}, "npx kipora init"), " created it and saved it in ", h("code", {}, "kipora-data/admin-key.txt"),
      " (", h("code", {}, "clave-admin.txt"), " in older installs)."),
    reason ? h("div", { class: "errors" }, reason) : null,
    input,
    h("div", { class: "actions" }, h("button", { class: "primary", onclick: go }, "Sign in")));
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
  if (!silent) state.message = r.check.ok ? { kind: "ok", text: "Draft saved." } : { kind: "error", text: "Draft saved, but it still has errors:", list: r.check.errors };
  await loadAgents();
  render();
  return r.check.ok;
}

async function publish() {
  if (!(await save(true))) {
    state.message = { kind: "error", text: "It cannot be published yet:", list: state.check.errors };
    return render();
  }
  state.busy = true;
  render();
  try {
    const r = await api("POST", `/studio/api/agents/${state.current}/publish`);
    state.message = r.ok
      ? { kind: "ok", text: `Published (version ${r.version}). It now answers on your website and in the API.` }
      : { kind: "error", text: "It could not be published:", list: r.errors };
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
  if (!confirm(`Delete "${state.current}"? It stops answering, and this cannot be undone.`)) return;
  await api("DELETE", `/studio/api/agents/${state.current}`);
  state.current = null;
  state.draft = null;
  await loadAgents();
  render();
}

async function createAgent(id, template) {
  id = id.trim().toLowerCase();
  if (!id) return alert("Write an id first (for example: clothes-shop).");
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
  if (w.code === "invented_figure") return `I removed "${w.label}: ${w.value}": that figure was not in what you wrote. If it is right, tell me.`;
  if (w.code === "figure_in_instructions") return `The instructions say "${w.value}", and you did not write that: check it.`;
  return w.code;
}

const KIND_NAMES = { text: "text", phone: "phone", email: "email", date: "date", number: "number" };
const kindText = (k) => k.split(", ").map((x) => KIND_NAMES[x] || x).join(", ");

/** A change the server computed (codes), in words. Removals first: they are what to check. */
function changeText(c) {
  const names = { name: "the name", description: "the description", tone: "the tone", instructions: "the instructions", fallback: "the fallback message" };
  switch (c.code) {
    case "fact_removed": return `Removed the fact "${c.label}: ${c.value}"`;
    case "fact_added": return `Added the fact "${c.label}: ${c.value}"`;
    case "fact_changed": return `"${c.label}": from "${c.from}" to "${c.to}"`;
    case "request_removed": return `Removed the request "${c.title}"`;
    case "request_added": return `Added the request "${c.title}"`;
    case "field_removed": return `"${c.request}" no longer asks for "${c.label}"`;
    case "field_added": return `"${c.request}" also asks for "${c.label}"`;
    case "field_changed": return `"${c.request}", "${c.label}": from ${kindText(c.from)} to ${kindText(c.to)}`;
    case "handoff": return !c.to ? "It no longer hands conversations over to the team" : !c.from ? `Hands over to the team: ${c.to}` : `Hands over to the team: from "${c.from}" to "${c.to}"`;
    default: return names[c.code] ? `Changed ${names[c.code]}` : c.code;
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
      state.assist.push({ who: "sys", text: (r.reply ? r.reply + "\n\n" : "") + "It could not prepare the agent: " + r.errors.join(" · ") });
    } else {
      const notes = [...r.warnings.map(warningText), ...(r.questions.length ? ["I still need to know: " + r.questions.join(" ")] : [])];
      const changes = [...r.changes.filter(isRemoval), ...r.changes.filter((c) => !isRemoval(c))]
        .map((c) => ({ text: changeText(c), removal: isRemoval(c) }));
      state.assist.push({ who: "bot", text: r.reply || (r.created ? "The agent is ready. Review it and try it." : "Done."), notes,
        changes: r.created ? null : changes });
      state.undo = r.created ? null : before;
      await loadAgents();
      await openAgent(r.id, true);
      state.message = { kind: "ok", text: r.created
        ? "The assistant made this draft. Review it, try it on the right and publish it when you like it."
        : "The assistant changed the draft (not published yet)." };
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
  state.assist.push({ who: "sys", text: "Back to the draft as it was before the last change." });
  await save(true);
  state.message = { kind: "ok", text: "Change undone." };
  render();
}

function assistLog() {
  return h("div", { class: "assist-log" },
    ...state.assist.flatMap((m) => [
      h("div", { class: `msg ${m.who}` }, m.text),
      m.changes ? h("div", { class: "changes" },
        h("b", {}, m.changes.length ? "Changes to the draft (check them):" : "Nothing in the draft changed."),
        m.changes.length ? h("ul", {}, ...m.changes.map((c) => h("li", { class: c.removal ? "removal" : "" }, c.text))) : null) : null,
      m.notes && m.notes.length ? h("ul", { class: "notes" }, ...m.notes.map((n) => h("li", {}, n))) : null,
    ]),
    state.busy ? h("div", { class: "msg sys" }, "The assistant is writing the agent... (with Ollama, a minute or two)") : null);
}

/** The card to create an agent: with the assistant, or by hand. */
function newAgentView() {
  const text = h("textarea", { rows: 8, disabled: state.busy, placeholder:
    "Example: We are Lua Hair Studio, 3 High Street, Bristol. Haircut £15, colour £35, highlights £45. " +
    "Open Monday to Friday 9 to 8 and Saturdays 10 to 2. I want it to answer questions and take booking requests: " +
    "name, phone and which service. We call back to confirm. If someone complains, let us know. Phone 0117 000 0000." });
  const go = () => { const t = text.value.trim(); if (t && !state.busy) sendAssist(t); };
  const id = h("input", { placeholder: "id, for example: clothes-shop" });
  return h("div", {},
    h("div", { class: "card" },
      h("h2", {}, "Create it with the assistant"),
      h("p", { class: "hint" }, "Describe your business in your own words (any language): what you do, prices, opening hours, address, what the agent should do and when it should tell you. " +
        "It prepares the agent; you review and try it before publishing. It does not invent figures: whatever you leave out, it asks you."),
      state.assist.length ? assistLog() : null,
      text,
      h("div", { class: "actions" },
        h("button", { class: "primary", disabled: state.busy, onclick: go }, state.busy ? "Working..." : "Create with the assistant"),
        h("button", { class: "link", onclick: () => { state.creating = false; render(); } }, "Cancel"))),
    h("div", { class: "card" },
      h("h2", {}, "Or start yourself"),
      h("label", {}, "Id"),
      h("p", { class: "hint" }, "Lower-case letters, digits and dashes. The internal name (used by the widget and the API)."),
      id,
      h("div", { class: "actions" },
        h("button", { onclick: () => createAgent(id.value, "blank") }, "Empty agent"),
        h("button", { onclick: () => createAgent(id.value, "smile-clinic") }, "Copy the dental clinic example"))));
}

/** The assistant inside the editor: ask for a change in words. */
function assistCard() {
  const input = h("textarea", { rows: 2, disabled: state.busy, placeholder: "Ask for a change: \"we are closed on Saturdays\", \"also ask for the email\", \"more formal\"..." });
  const go = () => { const t = input.value.trim(); if (t && !state.busy) sendAssist(t); };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); go(); } });
  return h("div", { class: "card assist" },
    h("h3", {}, "Assistant"),
    h("p", { class: "hint" }, "Ask for changes in your own words; it changes the draft and you decide whether to publish it."),
    state.assist.length ? assistLog() : null,
    h("div", { class: "row mt" }, input, h("button", { class: "fit primary", disabled: state.busy, onclick: go }, "Ask")),
    state.undo && !state.busy ? h("div", { class: "actions" }, h("button", { onclick: undoAssist }, "Undo the last change")) : null);
}

async function sendTry(text) {
  state.chat.push({ who: "user", text });
  state.busy = true;
  render();
  try {
    await save(true); // the test always uses the draft as it is on screen
    const r = await api("POST", `/studio/api/agents/${state.current}/try`, { message: text, thread: state.thread });
    if (!r.ok) state.chat.push({ who: "sys", text: "The draft has errors: " + r.errors.join(" · ") });
    else if (r.text) state.chat.push({ who: "bot", text: r.text, tools: r.tools });
    else state.chat.push({ who: "sys", text: `The conversation ended as "${r.status}". ${r.error || ""}`, tools: r.tools });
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
    body.push(h("p", { class: "hint" }, "The only source for these figures: the agent cannot give a price that is not here."));
    b.items.forEach((it, j) => body.push(h("div", { class: "row" },
      h("input", { value: it.label, placeholder: "What (Cleaning)", oninput: (e) => { it.label = e.target.value; } }),
      h("input", { value: it.value, placeholder: "Value (€60)", oninput: (e) => { it.value = e.target.value; } }),
      h("button", { class: "fit danger", title: "Remove", onclick: () => { b.items.splice(j, 1); render(); } }, "×"))));
    body.push(h("button", { onclick: () => { b.items.push({ label: "", value: "" }); render(); } }, "+ Add a fact"));
  } else if (b.type === "knowledge") {
    b.documents ||= [];
    body.push(h("p", { class: "hint" }, "Texts the agent searches before answering (FAQ, policies...)."));
    b.documents.forEach((d, j) => body.push(h("div", { class: "block" },
      h("div", { class: "row" },
        h("input", { value: d.name, placeholder: "Document name", oninput: (e) => { d.name = e.target.value; } }),
        h("button", { class: "fit danger", onclick: () => { b.documents.splice(j, 1); render(); } }, "Remove")),
      h("textarea", { rows: 6, value: d.text, oninput: (e) => { d.text = e.target.value; } }))));
    const file = h("input", { type: "file", accept: ".txt,.md,text/plain", onchange: async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      b.documents.push({ name: f.name, text: await f.text() });
      render();
    } });
    body.push(h("div", { class: "row" },
      h("button", { class: "fit", onclick: () => { b.documents.push({ name: "", text: "" }); render(); } }, "+ Write a document"),
      h("span", { class: "fit hint" }, "or upload a .txt:"), file));
  } else if (b.type === "collect") {
    b.fields ||= [];
    body.push(field("What it is for", b, "purpose", { hint: "Example: booking requests; the team calls back to confirm." }));
    body.push(h("label", {}, "Details it asks for"));
    b.fields.forEach((f, j) => body.push(h("div", { class: "row" },
      h("input", { value: f.label, placeholder: "Label (Phone)", oninput: (e) => { f.label = e.target.value; } }),
      h("input", { value: f.name, placeholder: "internal_name", oninput: (e) => { f.name = e.target.value; } }),
      h("select", { onchange: (e) => { f.kind = e.target.value; } },
        ...["text", "phone", "email", "date", "number"].map((k) => h("option", { value: k, selected: f.kind === k ? "" : null },
          KIND_NAMES[k]))),
      h("label", { class: "fit" }, h("input", { type: "checkbox", checked: f.required !== false, onchange: (e) => { f.required = e.target.checked; } }), " required"),
      h("button", { class: "fit danger", onclick: () => { b.fields.splice(j, 1); render(); } }, "×"))));
    body.push(h("button", { onclick: () => { b.fields.push({ name: "", label: "", kind: "text", required: true }); render(); } }, "+ Add a detail"));
  } else if (b.type === "handoff") {
    body.push(field("When to hand the conversation to a person", b, "when", { textarea: true, rows: 2, hint: "Example: emergencies, complaints, or when the customer asks to talk to someone." }));
  }
  return h("div", { class: "block" },
    h("div", { class: "head" },
      h("span", { class: "kind" }, BLOCK_NAMES[b.type] || b.type),
      h("span", { class: "grow" }),
      h("button", { class: "danger", onclick: remove }, "Remove block")),
    h("div", { class: "row" }, field("Title", b, "title"), field("Id", b, "id", { hint: "lower-case and dashes" })),
    ...body);
}

function addBlock(type) {
  const n = state.draft.blocks.filter((b) => b.type === type).length + 1;
  const id = { facts: "facts", knowledge: "documents", collect: "request", handoff: "team" }[type] + (n > 1 ? `-${n}` : "");
  const base = { type, id, title: BLOCK_NAMES[type] };
  if (type === "facts") base.items = [{ label: "", value: "" }];
  if (type === "knowledge") base.documents = [];
  if (type === "collect") Object.assign(base, { purpose: "", fields: [{ name: "name", label: "Name", kind: "text", required: true }, { name: "phone", label: "Phone", kind: "phone", required: true }] });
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
  const status = !row?.published ? h("span", { class: "badge off" }, "not published")
    : row.changed ? h("span", { class: "badge warn" }, `published v${state.version} · unpublished changes`)
    : h("span", { class: "badge ok" }, `published v${state.version}`);

  const msg = state.message && (state.message.kind === "ok"
    ? h("div", { class: "notice" }, state.message.text)
    : h("div", { class: "errors" }, state.message.text, state.message.list ? h("ul", {}, ...state.message.list.map((e) => h("li", {}, e))) : null));

  return h("div", {},
    h("div", { class: "card" },
      h("h2", {}, d.name || state.current, status),
      msg),
    assistCard(),
    h("div", { class: "card" },
      h("h3", {}, "1. Who it is"),
      h("div", { class: "row" }, field("Name", d, "name"), field("Tone", d, "tone", { placeholder: "Friendly, short sentences" })),
      field("Description", d, "description", { placeholder: "the chat assistant on the website of..." }),
      field("Instructions", d, "instructions", { textarea: true, rows: 6, hint: "In your own words: what it is for, what it does and what it must NEVER do." }),
      h("label", {}, h("input", { type: "checkbox", checked: d.public !== false, onchange: (e) => { d.public = e.target.checked; } }),
        " Public (anyone can write to it, like a website chat)")),
    h("div", { class: "card" },
      h("h3", {}, "2. What it can use (blocks)"),
      d.blocks.length ? null : h("p", { class: "hint" }, "Without blocks it can only chat: it gives no facts about your business."),
      ...d.blocks.map(blockEditor),
      h("div", { class: "actions" }, ...Object.keys(BLOCK_NAMES).map((t) => h("button", { onclick: () => addBlock(t) }, "+ " + BLOCK_NAMES[t])))),
    h("div", { class: "card" },
      h("h3", {}, "3. Guard rules"),
      h("p", { class: "hint" }, "Checked in code before the customer sees each answer. Recommended: all of them."),
      ...ALL_RULES.map((r) => h("label", {}, h("input", { type: "checkbox", checked: d.guard.rules.includes(r), onchange: (e) => {
        d.guard.rules = e.target.checked ? [...new Set([...d.guard.rules, r])] : d.guard.rules.filter((x) => x !== r);
      } }), " ", RULE_NAMES[r])),
      field("Fallback message", d.guard, "fallback", { hint: "What the customer sees when the agent cannot give a correct answer." })),
    h("div", { class: "card" },
      h("div", { class: "actions" },
        h("button", { onclick: () => save(false) }, "Save draft"),
        h("button", { class: "primary", disabled: state.busy, onclick: publish }, state.busy ? "Working..." : "Publish"),
        h("button", { onclick: () => { state.showJson = !state.showJson; render(); } }, state.showJson ? "Hide JSON" : "Show the spec (JSON)"),
        h("button", { class: "danger", onclick: removeAgent }, "Delete agent")),
      state.showJson ? h("pre", {}, JSON.stringify(d, null, 2)) : null,
      row?.published ? h("div", {},
        h("label", {}, "Put it on your website"),
        h("p", { class: "hint" }, "Create a key for your website (in the console, with Kipora stopped) and paste the line it gives you into your page:"),
        h("pre", {}, `npx kipora key widget --agent ${state.current} --origin https://your-site.com`)) : null));
}

function tryView() {
  const input = h("input", { placeholder: "Write as a customer would...", disabled: state.busy });
  const send = () => { const t = input.value.trim(); if (t && !state.busy) sendTry(t); };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") send(); });
  if (state.chat.length) setTimeout(() => input.focus({ preventScroll: true }), 0);
  return h("div", { class: "card" },
    h("h2", {}, "Try it"),
    h("p", { class: "hint" }, "Talk to the draft as it is on screen. What it saves shows up in the Inbox marked as a test."),
    h("div", { class: "chat" },
      state.chat.length ? null : h("div", { class: "empty" }, "Write below to start."),
      ...state.chat.flatMap((m) => [
        h("div", { class: `msg ${m.who}` }, m.text),
        m.tools && m.tools.length ? h("div", { class: "tools" }, "Used: " + m.tools.map((t) => t.tool + (t.outcome === "executed" ? "" : ` (${t.outcome})`)).join(", ")) : null,
      ]),
      state.busy ? h("div", { class: "msg sys" }, "Thinking... (with Ollama it may take a while)") : null),
    h("div", { class: "row mt" }, input, h("button", { class: "fit primary", onclick: send, disabled: state.busy }, "Send")),
    h("div", { class: "actions" }, h("button", { class: "link", onclick: () => { state.chat = []; state.thread = newThread(); render(); } }, "New conversation")));
}

function agentsView() {
  const list = h("div", { class: "card list" },
    h("h2", {}, "Agents"),
    ...state.agents.map((a) => h("button", { class: a.id === state.current ? "on" : "", onclick: () => openAgent(a.id) },
      a.name, h("br"), h("span", { class: "hint" }, a.id),
      a.published ? h("span", { class: `badge ${a.changed ? "warn" : "ok"}` }, a.changed ? "changes" : "published") : h("span", { class: "badge off" }, "draft"))),
    h("button", { class: "primary", onclick: () => {
      Object.assign(state, { creating: true, current: null, draft: null, assist: [], assistThread: newThread(), undo: null, message: null });
      render();
    } }, "+ New agent"));
  if (state.creating) return h("main", {}, list, newAgentView(), h("div"));
  if (!state.current) return h("main", {}, list, h("div", { class: "card empty" }, "Open an agent or create a new one."), h("div"));
  return h("main", {}, list, editorView(), tryView());
}

async function inboxView() {
  const wrap = h("main", { class: "single" }, h("div", { class: "card" }, h("div", { class: "empty" }, "Loading...")));
  const items = await api("GET", "/studio/api/inbox?status=all");
  const done = async (it, status) => { await api("POST", `/studio/api/inbox/${it.id}`, { status }); render(); };
  const describe = (it) => it.kind === "handoff"
    ? h("div", {}, it.data.summary)
    : h("div", {}, ...Object.entries(it.data).map(([k, v]) => h("div", {}, h("b", {}, k + ": "), String(v))));
  wrap.replaceChildren(h("div", { class: "card" },
    h("h2", {}, "Inbox"),
    h("p", { class: "hint" }, "What your agents collected or handed over to the team."),
    items.length ? h("table", {},
      h("tr", {}, h("th", {}, "Date"), h("th", {}, "Agent"), h("th", {}, "What"), h("th", {}, "Details"), h("th", {}, "")),
      ...items.map((it) => h("tr", {},
        h("td", {}, new Date(it.createdAt).toLocaleString()),
        h("td", {}, it.agent, it.test ? h("span", { class: "badge off" }, "test") : null),
        h("td", {}, it.kind === "handoff" ? "Hand over to the team" : it.title),
        h("td", {}, describe(it)),
        h("td", {}, it.status === "open"
          ? h("button", { onclick: () => done(it, "done") }, "Done")
          : h("button", { class: "link", onclick: () => done(it, "open") }, "Reopen"))))) : h("div", { class: "empty" }, "Nothing yet.")));
  return wrap;
}

// ---------- webhooks ----------

const EVENT_NAMES = {
  "request.created": "A new request (booking, order...)",
  "handoff.created": "A handover to the team (complaint, emergency...)",
  "agent.published": "An agent was published",
  ping: "Test",
};
const DELIVERY_NAMES = { ok: "delivered", pending: "pending", failed: "failed" };

async function webhooksView() {
  const hooks = await api("GET", "/studio/api/webhooks");
  const url = h("input", { placeholder: "https://your-crm.com/kipora", autocomplete: "off" });
  const desc = h("input", { placeholder: "What it is for (optional): my CRM, Zapier..." });
  const checks = Object.fromEntries((state.info?.webhookEvents || []).map((e) => [e, h("input", { type: "checkbox", checked: e !== "agent.published" })]));
  const errorBox = h("div");

  const create = async () => {
    const events = Object.keys(checks).filter((e) => checks[e].checked);
    try {
      const r = await api("POST", "/studio/api/webhooks", { url: url.value.trim(), events, description: desc.value });
      if (r.secret) {
        state.newSecret = { id: r.id, secret: r.secret };
        render();
      } else errorBox.replaceChildren(h("div", { class: "errors" }, r.message || "It could not be created."));
    } catch (e) {
      errorBox.replaceChildren(h("div", { class: "errors" }, e.message));
    }
  };
  const act = async (method, path, body) => {
    try { await api(method, path, body); } catch (e) { alert(e.message); }
    render();
  };

  const secretBox = state.newSecret && h("div", { class: "notice" },
    h("b", {}, "Copy this webhook's secret now. It will not be shown again:"),
    h("pre", {}, state.newSecret.secret),
    h("p", { class: "hint" }, "Your system uses it to check that each call really comes from Kipora (Kipora-Signature header)."),
    h("button", { onclick: () => { state.newSecret = null; render(); } }, "I have copied it"));

  const list = hooks.length ? h("table", {},
    h("tr", {}, h("th", {}, "Address"), h("th", {}, "Sends"), h("th", {}, "Recent deliveries"), h("th", {}, "")),
    ...hooks.map((w) => h("tr", {},
      h("td", {}, h("code", {}, w.url), w.description ? h("div", { class: "hint" }, w.description) : null,
        w.active ? null : h("span", { class: "badge off" }, "paused")),
      h("td", {}, ...w.events.map((e) => h("div", {}, EVENT_NAMES[e] || e))),
      h("td", {},
        h("span", { class: "badge ok" }, `${w.recent.ok} ok`),
        w.recent.pending ? h("span", { class: "badge warn" }, `${w.recent.pending} pending`) : null,
        w.recent.failed ? h("span", { class: "badge bad" }, `${w.recent.failed} failed`) : null),
      h("td", {}, h("div", { class: "actions" },
        h("button", { onclick: () => act("POST", `/studio/api/webhooks/${w.id}/test`) }, "Send a test"),
        h("button", { onclick: () => { state.openHook = state.openHook === w.id ? null : w.id; render(); } }, state.openHook === w.id ? "Hide deliveries" : "Show deliveries"),
        h("button", { onclick: () => act("POST", `/studio/api/webhooks/${w.id}/active`, { active: !w.active }) }, w.active ? "Pause" : "Resume"),
        h("button", { class: "danger", onclick: () => confirm("Delete this webhook? Its pending deliveries will not be sent.") && act("DELETE", `/studio/api/webhooks/${w.id}`) }, "Delete")))))) :
    h("div", { class: "empty" }, "No webhooks yet.");

  let deliveries = null;
  if (state.openHook && hooks.some((w) => w.id === state.openHook)) {
    const ds = await api("GET", `/studio/api/webhooks/${state.openHook}/deliveries`);
    deliveries = h("div", { class: "card" },
      h("div", { class: "head-row" }, h("h2", {}, "Recent deliveries"), h("button", { onclick: () => render() }, "Refresh")),
      h("p", { class: "hint" }, "If your system fails, Kipora retries on its own: after 10 s, 1 min, 5 min, 30 min, 2 h and 6 h."),
      ds.length ? h("table", {},
        h("tr", {}, h("th", {}, "Date"), h("th", {}, "What"), h("th", {}, "Status"), h("th", {}, "Attempts"), h("th", {}, "Answer"), h("th", {}, "")),
        ...ds.map((d) => h("tr", {},
          h("td", {}, new Date(d.createdAt).toLocaleString()),
          h("td", {}, EVENT_NAMES[d.type] || d.type),
          h("td", {}, h("span", { class: `badge ${d.status === "ok" ? "ok" : d.status === "failed" ? "bad" : "warn"}` }, DELIVERY_NAMES[d.status])),
          h("td", {}, String(d.attempts)),
          h("td", {}, d.lastError || (d.lastStatus ? `HTTP ${d.lastStatus}` : "")),
          h("td", {}, d.status === "ok" ? null : h("button", { onclick: () => act("POST", `/studio/api/deliveries/${d.id}/retry`) }, "Retry now"))))) :
        h("div", { class: "empty" }, "Nothing sent yet."));
  }

  return h("main", { class: "single" },
    h("div", { class: "card" },
      h("h2", {}, "Webhooks to your systems"),
      h("p", { class: "hint" }, "When something happens, Kipora sends it to the address you choose: your CRM, your calendar, Zapier... Every call is signed."),
      secretBox,
      list),
    deliveries,
    h("div", { class: "card" },
      h("h2", {}, "New webhook"),
      h("label", {}, "Address that receives the calls"),
      h("p", { class: "hint" }, "It must start with https:// (or http://localhost to test on your computer)."),
      url,
      h("label", {}, "What it is for"),
      desc,
      h("label", {}, "Send when..."),
      ...Object.entries(checks).map(([e, box]) => h("label", {}, box, " ", EVENT_NAMES[e] || e)),
      errorBox,
      h("div", { class: "actions" }, h("button", { class: "primary", onclick: create }, "Create webhook"))));
}

// ---------- page ----------

async function render(reason) {
  const app = document.getElementById("app");
  if (!state.key) return app.replaceChildren(loginView(reason));
  const tab = (id, text) => h("button", { class: state.view === id ? "on" : "", onclick: () => { state.view = id; render(); } }, text);
  const header = h("header", {},
    h("h1", {}, "Kipora Studio"),
    h("nav", {}, tab("agents", "Agents"), tab("inbox", "Inbox"), tab("webhooks", "Webhooks"), tab("projects", "Projects")),
    h("span", { class: "grow" }),
    h("span", { class: "who" }, state.info ? "Models: " + state.info.models.join(" → ") +
      (state.info.creatorModels && state.info.creatorModels.join() !== state.info.models.join() ? " · Assistant: " + state.info.creatorModels.join(" → ") : "") : ""),
    h("button", { onclick: () => logout() }, "Sign out"));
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
    pj.busy ? h("div", { class: "msg sys" }, "Working... (with a local model this can take a few minutes)") : null);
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

/** The two choices for the whole project, without editing forge.json by hand. */
function projectOptionsView() {
  let form;
  try { form = JSON.parse(pj.formText); } catch { return null; }
  const set = async (key, value) => {
    form[key] = value;
    pj.formText = JSON.stringify(form, null, 2);
    await saveProject(false);
  };
  const select = (key, value, options) => h("select", { onchange: (e) => set(key, e.target.value) },
    ...options.map(([v, text]) => h("option", { value: v, selected: v === value }, text)));
  return h("div", { class: "card mt" },
    h("h2", {}, "Options"),
    h("label", {}, "Website for your staff ",
      select("frontend", form.frontend || "none", [["none", "No: only the API"], ["razorPages", "Yes: a website (Razor Pages)"]])),
    h("p", { class: "hint" }, "A website where your team signs in and works with every entity, and administrators manage users. It calls the API, so every rule stays in one place."),
    h("label", {}, "API reference page ",
      select("apiDocs", form.apiDocs || "scalar", [["scalar", "Scalar"], ["swagger", "Swagger UI"], ["none", "None"]])),
    h("p", { class: "hint" }, "A page that lists every operation of the API, to try them while developing. Chosen when the project is first generated."));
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
    projectOptionsView(),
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
      result.ok && !result.conflicts ? h("p", { class: "hint" }, "Next: read README.md in the project's folder. In short: ",
        h("code", {}, `npx kipora forge setup ${d.folder}`), " (the administrator, once), then ",
        h("code", {}, "docker compose up -d --wait"), " and ", h("code", {}, `dotnet run --project src/${(d.form && d.form.project) || "<Name>"}.Api`), " in that folder.") : null,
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
      h("p", {}, "Projects are off on this server. Forge generates a full API (and, if you want, a website) from a description of your business. "
        + "It needs a boilerplate to start from. To turn it on, set in the .env next to Kipora, with your own folders:"),
      h("pre", {}, "KIPORA_FORGE_ROOT=C:/Work/projects\nKIPORA_FORGE_BASES=lear-api=C:/Work/templates/my-api"),
      h("p", { class: "hint" }, "The first is the only folder where Studio may create projects; the second, your boilerplates. Then restart Kipora. "
        + "Agents, the inbox and webhooks work without it.")));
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
