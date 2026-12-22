// Kipora Studio: the page. Plain JavaScript, no build step.
// Every text the server or the model sends is put in the page with textContent: it is never read as HTML.
"use strict";

const KEY_STORE = "kipora.studio.key";
const state = {
  key: sessionStorage.getItem(KEY_STORE),
  view: "agents",       // "agents" | "inbox" | "webhooks" | "projects" | "security"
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
    // Through the CSSOM: the page's CSP forbids style="..." attributes, not this.
    else if (k === "style") el.style.cssText = String(v);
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
      if (state.info.guard) {
        await openLinkedIncident();
        startAlertWatch();
      }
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
  "security.incident": "A security alert (Kipora Guard)",
  "security.digest": "The daily security digest (Kipora Guard)",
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
  // The page first: the Security view refreshes the count of open incidents shown on its tab.
  const body = state.view === "inbox" ? await inboxView() : state.view === "webhooks" ? await webhooksView()
    : state.view === "projects" ? await projectsView() : state.view === "security" ? await securityView() : agentsView();
  if (state.info && state.info.guard && state.view !== "security") await loadSecurity().catch(() => {});
  const tab = (id, text) => h("button", { class: state.view === id ? "on" : "", onclick: () => { state.view = id; render(); } }, text);
  const header = h("header", {},
    h("h1", {}, "Kipora Studio"),
    h("nav", {}, tab("agents", "Agents"), tab("inbox", "Inbox"), tab("webhooks", "Webhooks"), tab("projects", "Projects"),
      state.info && state.info.guard ? tab("security", sec.open ? `Security (${sec.open})` : "Security") : null),
    h("span", { class: "grow" }),
    h("span", { class: "who" }, state.info ? "Models: " + state.info.models.join(" → ") +
      (state.info.creatorModels && state.info.creatorModels.join() !== state.info.models.join() ? " · Assistant: " + state.info.creatorModels.join(" → ") : "") : ""),
    h("button", { onclick: () => logout() }, "Sign out"));
  app.replaceChildren(header, body);
}

(async () => {
  if (state.key) {
    try {
      state.info = await api("GET", "/studio/api/info");
      await loadAgents();
      if (state.info.guard) {
        await loadSecurity().catch(() => {});
        await openLinkedIncident();
        startAlertWatch();
      }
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

// ---------- Kipora Guard: Security ----------

const sec = {
  data: null,         // GET /studio/api/security
  open: 0,            // open incidents (shown on the tab)
  incident: null,     // the incident being looked at (GET /incidents/:id)
  newSource: null,    // { id, name, secret } just created: shown once
  showRules: false,
};

const SEVERITY_CLASS = { critical: "bad", high: "bad", medium: "warn", low: "off" };
const STATUS_TEXT = { open: "open", acknowledged: "seen", "false-alarm": "false alarm" };
const KIND_TEXT = { ip: "Address", user: "Account", key: "API key", source: "Source" };
const when = (iso) => (iso ? new Date(iso).toLocaleString() : "");
const until = (b) => (b.expiresAt ? when(b.expiresAt) : "until you lift it");

async function loadSecurity() {
  sec.data = await api("GET", "/studio/api/security");
  sec.open = sec.data.open;
  return sec.data;
}

async function secAct(method, path, body, after) {
  try {
    const r = await api(method, path, body);
    if (after) after(r);
  } catch (e) {
    alert(e.message);
  }
  if (sec.incident) sec.incident = await api("GET", `/studio/api/security/incidents/${sec.incident.id}`).catch(() => null);
  render();
}

function severityBadge(s) {
  return h("span", { class: `badge ${SEVERITY_CLASS[s] || "off"}` }, s.toUpperCase());
}

function blockButtons(kind, value, incidentId, reason) {
  const block = (minutes) => secAct("POST", "/studio/api/security/blocks", { kind, value, minutes, reason, ...(incidentId ? { incidentId } : {}) });
  return h("div", { class: "actions" },
    h("button", { onclick: () => block(60) }, `Block this ${KIND_TEXT[kind].toLowerCase()} 1 hour`),
    h("button", { onclick: () => block(24 * 60) }, "24 hours"),
    h("button", { class: "danger", onclick: () => confirm(`Block ${value} until you lift it?`) && block(null) }, "Until I lift it"));
}

function incidentCard(i) {
  const decide = (status) => secAct("POST", `/studio/api/security/incidents/${i.id}`, { status });
  const canBlock = ["ip", "user", "key"].includes(i.subjectKind) && !/removed/.test(i.subjectValue);
  return h("div", { class: "card" },
    h("div", { class: "head-row" }, h("h2", {}, severityBadge(i.severity), " ", i.title),
      h("button", { onclick: () => { sec.incident = null; render(); } }, "Close")),
    h("p", {}, i.summary),
    h("p", { class: "hint" }, i.explain),
    aiNoteBox(i),
    h("p", { class: "hint" }, `Status: ${STATUS_TEXT[i.status]}`, i.decidedBy ? ` · by ${i.decidedBy}, ${when(i.decidedAt)}` : "", i.note ? ` · ${i.note}` : ""),
    h("div", { class: "actions" },
      i.status !== "acknowledged" ? h("button", { class: "primary", onclick: () => decide("acknowledged") }, "I have seen it") : null,
      i.status !== "false-alarm" ? h("button", { onclick: () => decide("false-alarm") }, "False alarm") : null,
      i.status !== "false-alarm" && i.subjectKind !== "source" ? h("button", {
        title: "Marks it as a false alarm. For 7 days the same rule about the same address, account or key is still recorded, but gives no alert and blocks nothing.",
        onclick: () => secAct("POST", `/studio/api/security/incidents/${i.id}/quiet`, { days: 7 }),
      }, "False alarm, stay quiet 7 days") : null,
      i.status !== "open" ? h("button", { class: "link", onclick: () => decide("open") }, "Open again") : null),
    i.blocks.length ? h("div", {}, h("h3", { class: "mt" }, "Blocks"),
      ...i.blocks.map((b) => h("div", { class: "hint" }, `${KIND_TEXT[b.kind]} ${b.value} · by ${b.by} · ${b.liftedAt ? `lifted by ${b.liftedBy}` : until(b)}`))) : null,
    canBlock ? blockButtons(i.subjectKind, i.subjectValue, i.id, i.title) : null,
    h("h3", { class: "mt" }, "What happened (newest first)"),
    i.events.length ? h("table", {},
      h("tr", {}, h("th", {}, "When"), h("th", {}, "What"), h("th", {}, "From"), h("th", {}, "Details")),
      ...i.events.map((e) => h("tr", {},
        h("td", {}, when(e.at)),
        h("td", {}, e.type, e.status ? ` (${e.status})` : ""),
        h("td", {}, e.ip || "", e.user ? h("div", { class: "hint" }, e.user) : null, e.key ? h("div", { class: "hint" }, `key ${e.key}`) : null),
        h("td", {},
          e.path ? h("code", {}, `${e.method || ""} ${e.path}`) : null,
          e.field ? h("div", { class: "hint" }, `field: ${e.field}`) : null,
          e.sample ? h("div", {}, h("code", {}, e.sample)) : null,
          e.detail ? h("div", { class: "hint" }, e.detail) : null,
          e.findings.length ? h("div", {}, ...e.findings.map((f) => h("span", { class: "badge bad" }, f.kind))) : null)))) :
      h("div", { class: "empty" }, "The events were deleted after 30 days."));
}

function permissionsCard(p) {
  const rows = ["ip", "user", "key"].map((k) => {
    const on = h("input", { type: "checkbox", checked: p.block[k].enabled });
    const max = h("input", { type: "number", min: 1, max: 10080, value: p.block[k].maxMinutes, style: "width:90px" });
    return { k, on, max };
  });
  const allow = h("textarea", { rows: 2 }, p.allowlist.join("\n"));
  const save = () => secAct("PUT", "/studio/api/security/permissions", {
    block: Object.fromEntries(rows.map((r) => [r.k, { enabled: r.on.checked, maxMinutes: Number(r.max.value) }])),
    allowlist: allow.value.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean),
  });
  const what = { ip: "Block an attacking address", user: "Block an account that seems taken over", key: "Block an API key used from a new place" };
  const anyOn = rows.some((r) => r.on.checked);
  return h("div", { class: "card" },
    h("h2", {}, "What Guard may do on its own"),
    h("p", { class: "hint" }, "Guard always tells you. With your permission it can also block an attack at once, for a limited time; then you decide whether the block stays. It never changes code, data or settings of your systems."),
    anyOn ? null : h("div", { class: "notice" }, "Automatic blocks are off: Guard only warns you."),
    h("table", {},
      h("tr", {}, h("th", {}, "Allowed"), h("th", {}, "What"), h("th", {}, "Longest block (minutes)")),
      ...rows.map((r) => h("tr", {}, h("td", {}, r.on), h("td", {}, what[r.k]), h("td", {}, r.max)))),
    h("label", {}, "Never block these addresses on its own"),
    h("p", { class: "hint" }, "Your office, your servers. One per line; ranges like 10.0.0.0/8 work. 127.0.0.1 and ::1 are this computer."),
    allow,
    h("div", { class: "actions" }, h("button", { class: "primary", onclick: save }, "Save permissions")));
}

function sourcesCard(sources) {
  const name = h("input", { placeholder: "name, for example: my-shop" });
  const hb = h("input", { type: "number", min: 1, placeholder: "minutes (empty: no alarm)" });
  const create = () => secAct("POST", "/studio/api/security/sources", { name: name.value.trim(), heartbeatMin: hb.value ? Number(hb.value) : null },
    (r) => { sec.newSource = r; });
  const kindText = { push: "sends events", log: "log file", internal: "Kipora itself" };
  const secretBox = sec.newSource && h("div", { class: "notice" },
    h("b", {}, `Copy the secret of "${sec.newSource.name}" now. It will not be shown again:`),
    h("pre", {}, `KIPORA_GUARD_URL=${location.origin}\nKIPORA_GUARD_SOURCE=${sec.newSource.id}\nKIPORA_GUARD_SECRET=${sec.newSource.secret}`),
    h("p", { class: "hint" }, "Put these three lines in that system's settings (never in browser code). From Node.js: guardClient({ url, source, secret }).send([...]) from @kipora/guard. Every call is signed with HMAC-SHA256: see the guide."),
    h("button", { onclick: () => { sec.newSource = null; render(); } }, "I have copied it"));
  return h("div", { class: "card" },
    h("h2", {}, "What Guard watches"),
    h("p", { class: "hint" }, "Kipora itself is always watched. Log files come from KIPORA_GUARD_LOGS in .env (read only). Other systems send signed events."),
    secretBox,
    h("table", {},
      h("tr", {}, h("th", {}, "Name"), h("th", {}, "How"), h("th", {}, "Last 24 h"), h("th", {}, "Last event"), h("th", {}, "Silence alarm"), h("th", {}, "")),
      ...sources.map((s) => h("tr", {},
        h("td", {}, s.name, s.active ? null : h("span", { class: "badge off" }, "paused"), s.quiet ? h("span", { class: "badge bad" }, "quiet") : null),
        h("td", {}, kindText[s.kind] || s.kind, s.log ? h("div", { class: "hint" }, h("code", {}, `${s.log.format}: ${s.log.path}`)) : null),
        h("td", {}, String(s.events24h)),
        h("td", {}, when(s.lastEventAt) || "never"),
        h("td", {}, s.heartbeatMin ? `after ${s.heartbeatMin} min` : "off"),
        h("td", {}, s.kind === "push" ? h("div", { class: "actions" },
          h("button", { onclick: () => secAct("POST", `/studio/api/security/sources/${s.id}`, { active: !s.active }) }, s.active ? "Pause" : "Resume"),
          h("button", { class: "danger", onclick: () => confirm(`Delete "${s.name}"? Its secret stops working.`) && secAct("DELETE", `/studio/api/security/sources/${s.id}`) }, "Delete")) : null)))),
    h("label", {}, "Add a system that sends events"),
    h("div", { class: "row" }, name, hb, h("button", { class: "fit primary", onclick: create }, "Add")),
    h("p", { class: "hint" }, "Silence alarm: if it sends nothing for that many minutes, Guard warns you (a sensor may have been turned off)."));
}

function blocksCard(blocks) {
  const kind = h("select", {}, h("option", { value: "ip" }, "Address (IP)"), h("option", { value: "user" }, "Account"), h("option", { value: "key" }, "API key"));
  const value = h("input", { placeholder: "203.0.113.7, anna@example.com, my-key..." });
  const dur = h("select", {}, h("option", { value: "60" }, "1 hour"), h("option", { value: "1440" }, "24 hours"), h("option", { value: "10080" }, "7 days"), h("option", { value: "" }, "Until I lift it"));
  const reason = h("input", { placeholder: "Why (you will see it later)" });
  const add = () => secAct("POST", "/studio/api/security/blocks", { kind: kind.value, value: value.value.trim(), minutes: dur.value ? Number(dur.value) : null, reason: reason.value.trim() || "blocked by hand" });
  return h("div", { class: "card" },
    h("h2", {}, "Active blocks"),
    h("p", { class: "hint" }, "Kipora refuses blocked addresses itself; your systems ask Guard (POST /guard/check) or keep a copy (GET /guard/blocks)."),
    blocks.length ? h("table", {},
      h("tr", {}, h("th", {}, "What"), h("th", {}, "Why"), h("th", {}, "By"), h("th", {}, "Until"), h("th", {}, "")),
      ...blocks.map((b) => h("tr", {},
        h("td", {}, `${KIND_TEXT[b.kind]} `, h("code", {}, b.value)),
        h("td", {}, b.reason),
        h("td", {}, b.by === "guard" ? "Guard (with your permission)" : b.by),
        h("td", {}, until(b)),
        h("td", {}, h("div", { class: "actions" },
          h("button", { onclick: () => secAct("POST", `/studio/api/security/blocks/${b.id}/lift`) }, "Lift"),
          h("button", { onclick: () => secAct("POST", `/studio/api/security/blocks/${b.id}`, { minutes: 24 * 60 }) }, "24 h more"),
          b.expiresAt ? h("button", { onclick: () => secAct("POST", `/studio/api/security/blocks/${b.id}`, { minutes: null }) }, "Keep it") : null))))) :
      h("div", { class: "empty" }, "Nothing is blocked."),
    h("label", {}, "Block by hand"),
    h("div", { class: "row" }, kind, value, dur),
    h("div", { class: "row mt" }, reason, h("button", { class: "fit", onclick: add }, "Block")));
}

async function securityView() {
  const d = await loadSecurity();
  const openOnes = d.incidents.filter((i) => i.status === "open");
  const list = d.incidents.length ? h("table", {},
    h("tr", {}, h("th", {}, "Last seen"), h("th", {}, "How serious"), h("th", {}, "What"), h("th", {}, "Who"), h("th", {}, "Events"), h("th", {}, "Status"), h("th", {}, "")),
    ...d.incidents.map((i) => h("tr", {},
      h("td", {}, when(i.lastAt)),
      h("td", {}, severityBadge(i.severity)),
      h("td", {}, i.title),
      h("td", {}, `${KIND_TEXT[i.subjectKind] || ""} `, h("code", {}, i.subjectKind === "source" ? (d.sources.find((s) => s.id === i.subjectValue) || {}).name || i.subjectValue : i.subjectValue)),
      h("td", {}, String(i.count)),
      h("td", {}, h("span", { class: `badge ${i.status === "open" ? "bad" : "off"}` }, STATUS_TEXT[i.status])),
      h("td", {}, h("button", { onclick: async () => { sec.incident = await api("GET", `/studio/api/security/incidents/${i.id}`); render(); } }, "Open"))))) :
    h("div", { class: "empty" }, "Nothing suspicious so far.");

  const rules = h("div", { class: "card" },
    h("div", { class: "head-row" }, h("h2", {}, "The rules"),
      h("button", { onclick: () => { sec.showRules = !sec.showRules; render(); } }, sec.showRules ? "Hide" : "Show")),
    h("p", { class: "hint" }, "Fixed rules decide what is an attack, not an AI: they answer in milliseconds and nobody can talk them out of it."),
    ...d.advice.map((a) => h("div", { class: "notice" }, h("b", {}, a.title), `: ${a.text} `,
      h("button", { onclick: () => {
        const r = d.rules.find((x) => x.id === a.rule);
        secAct("PUT", `/studio/api/security/rules/${a.rule}`, { enabled: r.enabled, count: a.suggest.count, windowMin: r.windowMin, severity: r.severity });
      } }, `Use ${a.suggest.count}`))),
    d.rules.some((r) => !r.enabled) ? h("div", { class: "errors" }, `Turned off: ${d.rules.filter((r) => !r.enabled).map((r) => r.title).join(", ")}. Guard does not watch for these.`) : null,
    sec.showRules ? h("div", {},
      h("p", { class: "hint" }, "You can change how many events open an incident, in how many minutes, and how serious it is. The rule itself stays the same. Every change is in the audit log."),
      h("table", {},
        h("tr", {}, h("th", {}, "Rule"), h("th", {}, "Events"), h("th", {}, "Within (min)"), h("th", {}, "How serious"), h("th", {}, "On"), h("th", {}, "May block"), h("th", {}, "")),
        ...d.rules.map((r) => {
          if (!r.count) {
            return h("tr", {}, h("td", {}, h("b", {}, r.title), h("div", { class: "hint" }, r.explain)), h("td", {}, "—"), h("td", {}, "—"), h("td", {}, severityBadge(r.severity)), h("td", {}, "always"), h("td", {}, "no"), h("td", {}));
          }
          const count = h("input", { type: "number", min: 1, max: 10000, value: r.count, style: "width:80px" });
          const win = h("input", { type: "number", min: 1, max: 1440, value: r.windowMin, style: "width:80px" });
          const sevSel = h("select", { style: "min-width:105px" }, ...["low", "medium", "high", "critical"].map((v) => h("option", { value: v, ...(v === r.severity ? { selected: true } : {}) }, v)));
          const on = h("input", { type: "checkbox", checked: r.enabled });
          return h("tr", {},
            h("td", {}, h("b", {}, r.title), h("div", { class: "hint" }, r.explain),
              r.tuned && r.shipped ? h("div", { class: "hint" }, `Changed by you. As shipped: ${r.shipped.count} in ${r.shipped.windowMin} min, ${r.shipped.severity}.`) : null),
            h("td", {}, count), h("td", {}, win), h("td", {}, sevSel), h("td", {}, on),
            h("td", {}, r.block ? `${KIND_TEXT[r.block.kind]}, ${r.block.minutes} min` : "no"),
            h("td", {},
              h("button", { onclick: () => {
                if (!on.checked && !confirm(`Turn off "${r.title}"? Guard will not watch for it until you turn it on again.`)) return;
                secAct("PUT", `/studio/api/security/rules/${r.id}`, { enabled: on.checked, count: Number(count.value), windowMin: Number(win.value), severity: sevSel.value });
              } }, "Save"),
              r.tuned ? h("button", { class: "link", onclick: () => secAct("DELETE", `/studio/api/security/rules/${r.id}`) }, "As shipped") : null));
        }))) : null);

  const quiet = d.quiets.length ? h("div", { class: "card" },
    h("h2", {}, "Quiet list (false alarms)"),
    h("p", { class: "hint" }, "Guard still records these and shows them in the list, but gives no alert and blocks nothing until the date."),
    h("table", {},
      h("tr", {}, h("th", {}, "Rule"), h("th", {}, "About"), h("th", {}, "Until"), h("th", {}, "Asked by"), h("th", {}, "")),
      ...d.quiets.map((q) => h("tr", {},
        h("td", {}, (d.rules.find((r) => r.id === q.rule) || {}).title || q.rule),
        h("td", {}, `${KIND_TEXT[q.subjectKind] || ""} `, h("code", {}, q.subjectValue)),
        h("td", {}, when(q.until)),
        h("td", {}, q.by, q.note ? h("div", { class: "hint" }, q.note) : null),
        h("td", {}, h("button", { onclick: () => secAct("DELETE", `/studio/api/security/quiets/${q.id}`) }, "Watch again")))))) : null;

  return h("main", { class: "single" },
    sec.incident ? incidentCard(sec.incident) : null,
    h("div", { class: "card" },
      h("div", { class: "head-row" }, h("h2", {}, "Security (Kipora Guard)"), h("button", { onclick: () => render() }, "Refresh")),
      h("p", { class: "hint" }, "Guard watches and warns you at once. It only blocks what you allowed, for a limited time, and you decide afterwards."),
      openOnes.length ? h("div", { class: "errors" }, `${openOnes.length} open incident${openOnes.length === 1 ? "" : "s"}: open each one and decide.`) : null,
      list),
    blocksCard(d.blocks),
    permissionsCard(d.permissions),
    await alertDesignCard(),
    sourcesCard(d.sources),
    await aiCard(),
    await reviewCard(),
    quiet,
    rules);
}

// ---------- Kipora Guard G3: the AI explains (it never acts) ----------

function aiNoteBox(i) {
  const n = i.aiNote;
  const busy = h("span", { class: "hint" });
  const ask = async (btn) => {
    btn.disabled = true;
    busy.textContent = " The AI is reading the incident... (a local model can take a minute the first time)";
    try {
      i.aiNote = await api("POST", `/studio/api/security/incidents/${i.id}/explain`);
      sec.incident = i;
      render();
    } catch (e) {
      busy.textContent = ` ${e.message}`;
      btn.disabled = false;
    }
  };
  const btn = h("button", { onclick: () => ask(btn) }, n ? "Explain again" : "Explain with AI");
  return h("div", { class: "ai-note" },
    n ? h("div", {},
      h("div", { class: "hint" }, `What the AI thinks · ${n.model} · ${when(n.createdAt)} · an AI can be wrong: the events below are the facts`),
      h("div", { class: "ai-text" }, n.text),
      aiCheckLine(n.checks)) : null,
    h("div", {}, btn, busy));
}

function aiCheckLine(c) {
  if (!c) return null;
  if (c.ok) return h("div", { class: "hint" }, c.retried
    ? "Guard checked it against the facts. The first answer said things that were not in them, so the AI was asked again."
    : "Guard checked it against the facts: every address, account, path and number is in them.");
  return h("div", { class: "ai-warn" }, `Guard removed ${c.removed} sentence${c.removed === 1 ? "" : "s"} that said things not in the facts: ${c.issues.join("; ")}.`);
}

async function aiCard() {
  const d = await api("GET", "/studio/api/security/ai");
  sec.ai = d;
  const auto = h("input", { type: "checkbox", checked: d.settings.autoExplain });
  const lang = h("select", {}, ...Object.entries(d.languages).map(([k, v]) => h("option", { value: k, ...(d.settings.language === k ? { selected: true } : {}) }, v)));
  const hour = h("select", {}, h("option", { value: "", ...(d.settings.digestHour === null ? { selected: true } : {}) }, "No daily digest"),
    ...Array.from({ length: 24 }, (_, n) => h("option", { value: String(n), ...(d.settings.digestHour === n ? { selected: true } : {}) }, `Every day at ${String(n).padStart(2, "0")}:00`)));
  const save = () => secAct("PUT", "/studio/api/security/ai", { autoExplain: auto.checked, language: lang.value, digestHour: hour.value === "" ? null : Number(hour.value) });
  const digestBtn = h("button", {}, "Make a digest now");
  digestBtn.onclick = async () => {
    digestBtn.disabled = true;
    digestBtn.textContent = "Writing the digest...";
    await secAct("POST", "/studio/api/security/digest");
  };
  const last = d.digests[0];
  return h("div", { class: "card" },
    h("h2", {}, "The AI helper"),
    h("p", { class: "hint" }, "A model on this computer explains incidents in plain words and writes a short daily digest. It only explains: it cannot block, lift, close or change anything, and the rules decide what is an attack."),
    h("p", { class: "hint" }, "To keep it honest, the model only gets facts Guard computed, strict rules (no guessing, no inventing, never worse than the rule) and temperature 0. Guard then checks every address, account, path and number it writes against the facts; if something is not there, the AI is asked again, and what is still wrong is removed."),
    h("p", {}, "Explains: ", h("code", {}, d.model || "no model"), " · Reviews code: ", h("code", {}, d.reviewModel || "no model (fixed checks only)")),
    ...d.notes.map((n) => h("div", { class: "notice" }, n)),
    h("label", {}, auto, " Explain high and critical incidents as soon as they open"),
    h("div", { class: "row" }, h("div", {}, h("label", {}, "Language of the AI's text"), lang), h("div", {}, h("label", {}, "Daily digest (this computer's time)"), hour)),
    h("div", { class: "actions" }, h("button", { class: "primary", onclick: save }, "Save"), digestBtn),
    last ? h("div", {},
      h("h3", { class: "mt" }, `Last digest · ${when(last.createdAt)}`),
      h("div", { class: "ai-text" }, last.text),
      last.aiText ? h("div", {}, h("div", { class: "hint" }, `In short (${last.model}, an AI can be wrong):`), h("div", { class: "ai-text" }, last.aiText), aiCheckLine(last.aiChecks)) : null) : null);
}

async function reviewCard() {
  const d = sec.ai || await api("GET", "/studio/api/security/ai");
  const path = h("input", { placeholder: d.reviewRoots[0] ? `${d.reviewRoots[0]}\\MyProject` : "C:\\Projects\\MyProject" });
  const useAi = h("input", { type: "checkbox", checked: !!d.reviewModel, ...(d.reviewModel ? {} : { disabled: true }) });
  const start = () => secAct("POST", "/studio/api/security/reviews", { path: path.value, ai: useAi.checked }, (r) => { sec.review = r; pollReview(r.id); });
  const open = async (id) => { sec.review = await api("GET", `/studio/api/security/reviews/${id}`); render(); };
  const r = sec.review;
  return h("div", { class: "card" },
    h("h2", {}, "Review a project (read-only)"),
    h("p", { class: "hint" }, "Guard reads a project's files and lists security problems: secrets in files, CORS open to everyone, token checks turned off, SQL built from text, HTML shown without escaping... It only reads: it never changes a file."),
    h("p", { class: "hint" }, "Studio may review folders inside: ", ...d.reviewRoots.map((x) => h("code", {}, x, " ")), "For any other folder: ", h("code", {}, "npx kipora guard review <folder>")),
    h("div", { class: "row" }, h("div", { class: "grow" }, h("label", {}, "Project folder"), path)),
    h("label", {}, useAi, ` Also let the AI read the most important files${d.reviewModel ? ` (${d.reviewModel}, slower)` : " (no code model)"}`),
    h("div", { class: "actions" }, h("button", { class: "primary", onclick: start }, "Review")),
    d.reviews.length ? h("table", {},
      h("tr", {}, h("th", {}, "When"), h("th", {}, "Folder"), h("th", {}, "Found"), h("th", {}, "")),
      ...d.reviews.map((x) => h("tr", {},
        h("td", {}, when(x.createdAt)),
        h("td", {}, h("code", {}, x.root)),
        h("td", {}, x.status === "running" ? "reading..." : x.status === "failed" ? `failed: ${x.error}` : `${x.high} high, ${x.medium} medium, ${x.low} low · ${x.files} files${x.model ? ` · with AI${x.aiDropped ? `, ${x.aiDropped} AI guesses thrown away` : ""}` : ""}`),
        h("td", {}, x.status === "done" ? h("button", { onclick: () => open(x.id) }, "Open") : null)))) : null,
    r && r.status === "done" ? reviewDetails(r) : null);
}

function reviewDetails(r) {
  return h("div", {},
    h("div", { class: "head-row" }, h("h3", { class: "mt" }, `${r.root} · ${r.findings.length} finding${r.findings.length === 1 ? "" : "s"}`),
      h("div", {},
        h("button", { onclick: () => downloadReview(r) }, "Download report (.md)"),
        h("button", { onclick: () => { sec.review = null; render(); } }, "Close"))),
    h("p", { class: "hint" }, "\"rule\" = a fixed check. \"AI\" = the model's opinion: check it. For each AI finding Guard made sure the quoted code is really in the file, and a second, sceptical reading kept only what it found real (\"unsure\" ones are shown as low). Nothing was changed in the project."),
    r.aiDropped ? h("div", { class: "notice" }, `Guard threw away ${r.aiDropped} other AI suggestion${r.aiDropped === 1 ? "" : "s"}: the quoted code was not in the file, it was not a security problem, or the second reading found it not real.`) : null,
    r.findings.length ? h("table", {},
      h("tr", {}, h("th", {}, "How serious"), h("th", {}, "What"), h("th", {}, "Where"), h("th", {}, "What to do")),
      ...r.findings.map((f) => h("tr", {},
        h("td", {}, severityBadge(f.severity), " ", h("span", { class: "badge off" }, f.by === "ai" ? (f.verified === "unsure" ? "AI, unsure" : "AI") : "rule")),
        h("td", {}, h("b", {}, f.title), h("div", { class: "hint" }, f.why), f.evidence ? h("div", {}, h("code", {}, f.evidence)) : null),
        h("td", {}, h("code", {}, f.line ? `${f.file}:${f.line}` : f.file)),
        h("td", {}, f.fix)))) :
      h("div", { class: "empty" }, "Nothing found. Good, but no tool can prove a project is safe."));
}

async function downloadReview(r) {
  const res = await fetch(`/studio/api/security/reviews/${r.id}/report.md`, { headers: { Authorization: `Bearer ${state.key}` } });
  const blob = await res.blob();
  const a = h("a", { href: URL.createObjectURL(blob), download: `kipora-guard-review-${r.createdAt.slice(0, 10)}.md` });
  document.body.append(a);
  a.click();
  a.remove();
}

function pollReview(id) {
  const t = setInterval(async () => {
    const r = await api("GET", `/studio/api/security/reviews/${id}`).catch(() => null);
    if (!r || r.status === "running") return;
    clearInterval(t);
    if (state.view === "security") {
      sec.review = r;
      render();
    }
  }, 3000);
}

// ---------- Kipora Guard: the alert pop-up ----------

const SEVERITY_ORDER = ["low", "medium", "high", "critical"];
const SEEN_STORE = "kipora.guard.seen";
const alerts = { style: null, timer: null, showing: null, preview: false };

/** The built-in pictures, drawn in the chosen colour. */
function iconSvg(name, color) {
  const c = color;
  const shapes = {
    robot: `<rect x="14" y="20" width="36" height="30" rx="8" fill="${c}"/><circle cx="26" cy="34" r="5" fill="#fff"/><circle cx="38" cy="34" r="5" fill="#fff"/>
      <circle cx="26" cy="34" r="2" fill="${c}"/><circle cx="38" cy="34" r="2" fill="${c}"/><rect x="25" y="43" width="14" height="3" rx="1.5" fill="#fff"/>
      <line x1="32" y1="20" x2="32" y2="11" stroke="${c}" stroke-width="3"/><circle cx="32" cy="9" r="4" fill="${c}"/>
      <rect x="8" y="30" width="6" height="12" rx="3" fill="${c}"/><rect x="50" y="30" width="6" height="12" rx="3" fill="${c}"/>`,
    shield: `<path d="M32 6 L54 14 V30 C54 44 44 54 32 58 C20 54 10 44 10 30 V14 Z" fill="${c}"/>
      <path d="M22 32 L29 39 L43 24" stroke="#fff" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`,
    siren: `<path d="M18 46 V32 C18 24 24 18 32 18 C40 18 46 24 46 32 V46 Z" fill="${c}"/><rect x="12" y="46" width="40" height="8" rx="3" fill="${c}"/>
      <path d="M26 32 C26 28 28 26 32 26" stroke="#fff" stroke-width="3" fill="none" stroke-linecap="round"/>
      <g stroke="${c}" stroke-width="3" stroke-linecap="round"><line x1="32" y1="4" x2="32" y2="11"/><line x1="10" y1="12" x2="15" y2="17"/>
      <line x1="54" y1="12" x2="49" y2="17"/><line x1="4" y1="30" x2="10" y2="30"/><line x1="60" y1="30" x2="54" y2="30"/></g>`,
    eye: `<path d="M4 32 C14 16 50 16 60 32 C50 48 14 48 4 32 Z" fill="${c}"/><circle cx="32" cy="32" r="10" fill="#fff"/><circle cx="32" cy="32" r="5" fill="${c}"/>`,
    bell: `<path d="M32 8 C22 8 16 16 16 26 V38 L10 46 H54 L48 38 V26 C48 16 42 8 32 8 Z" fill="${c}"/><circle cx="32" cy="52" r="6" fill="${c}"/>
      <rect x="29" y="4" width="6" height="6" rx="3" fill="${c}"/>`,
  };
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${shapes[name] || shapes.robot}</svg>`)}`;
}

function alertIcon(style) {
  if (style.icon === "symbol") return h("div", { class: "alert-symbol", style: `color:${style.color}` }, style.symbol || "!");
  const src = style.icon === "image" && style.image ? style.image : iconSvg(style.icon, style.color);
  return h("img", { class: "alert-icon", src, alt: "" });
}

function seenMap() {
  try { return JSON.parse(localStorage.getItem(SEEN_STORE) || "{}"); } catch { return {}; }
}
function markSeen(list) {
  const seen = seenMap();
  for (const i of list) seen[i.id] = i.notifiedAt;
  const keep = Object.entries(seen).slice(-300);
  localStorage.setItem(SEEN_STORE, JSON.stringify(Object.fromEntries(keep)));
}

/** A short two-tone beep (no sound file: the page loads nothing from outside). */
function beep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [880, 660].forEach((f, n) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0.15, ctx.currentTime + n * 0.25);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + n * 0.25 + 0.22);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + n * 0.25);
      o.stop(ctx.currentTime + n * 0.25 + 0.24);
    });
  } catch { /* no sound: the pop-up is enough */ }
}

function closeAlert() {
  document.getElementById("guard-alert")?.remove();
  alerts.showing = null;
}

/** Shows the pop-up: the most serious new incident first, "and N more" for the rest. */
function showAlert(style, list, preview) {
  closeAlert();
  const sorted = [...list].sort((a, b) => SEVERITY_ORDER.indexOf(b.severity) - SEVERITY_ORDER.indexOf(a.severity));
  const first = sorted[0];
  alerts.showing = sorted;
  const later = () => { if (!preview) markSeen(sorted); closeAlert(); };
  const open = async () => {
    if (!preview) markSeen(sorted);
    closeAlert();
    if (preview) return;
    state.view = "security";
    sec.incident = await api("GET", `/studio/api/security/incidents/${first.id}`).catch(() => null);
    await render();
    window.scrollTo(0, 0);
  };
  const box = h("div", { class: `alert-box ${style.animate ? "pulse" : ""}`, role: "alertdialog", "aria-modal": "true", "aria-labelledby": "guard-alert-title", style: `border-top:6px solid ${style.color}` },
    alertIcon(style),
    h("h2", { id: "guard-alert-title", style: `color:${style.color}` }, style.title),
    h("div", {}, severityBadge(first.severity), " ", h("b", {}, first.title)),
    h("p", {}, first.summary),
    h("p", { class: "hint" }, first.explain),
    sorted.length > 1 ? h("p", { class: "hint" }, `And ${sorted.length - 1} more open incident${sorted.length === 2 ? "" : "s"}.`) : null,
    preview ? h("p", { class: "hint" }, "This is a preview with an example.") : null,
    h("div", { class: "actions" },
      h("button", { class: "primary", style: `background:${style.color};border-color:${style.color}`, onclick: open }, style.button),
      h("button", { onclick: later }, style.later)));
  const overlay = h("div", { id: "guard-alert", class: `alert-overlay ${style.position === "corner" ? "corner" : ""}`,
    onclick: (e) => { if (e.target === overlay && style.position !== "corner") later(); } }, box);
  overlay.addEventListener("keydown", (e) => { if (e.key === "Escape") later(); });
  document.body.append(overlay);
  box.querySelector("button.primary").focus();
  if (style.sound) beep();
}

/** Every 10 seconds: is there an open incident, serious enough, that this browser has not shown yet? */
async function checkAlerts() {
  if (!state.key || alerts.showing) return;
  let data;
  try { data = await api("GET", "/studio/api/security/alerts"); } catch { return; }
  alerts.style = data.style;
  const seen = seenMap();
  const min = SEVERITY_ORDER.indexOf(data.style.minSeverity);
  const fresh = data.incidents.filter((i) => SEVERITY_ORDER.indexOf(i.severity) >= min && seen[i.id] !== i.notifiedAt);
  if (sec.open !== data.incidents.length) {
    sec.open = data.incidents.length;
    const t = [...document.querySelectorAll("header nav button")].find((b) => b.textContent.startsWith("Security"));
    if (t) t.textContent = sec.open ? `Security (${sec.open})` : "Security";
  }
  if (fresh.length) showAlert(data.style, fresh, false);
}

function startAlertWatch() {
  if (alerts.timer) return;
  checkAlerts();
  alerts.timer = setInterval(checkAlerts, 10_000);
}

// ---------- Kipora Guard: the pop-up designer ----------

const ICON_NAMES = { robot: "Robot", shield: "Shield", siren: "Siren", eye: "Eye", bell: "Bell", symbol: "A symbol or emoji", image: "My own picture" };
const EXAMPLE = { id: "inc_example", title: "Password guessing from one address", severity: "high", notifiedAt: "",
  summary: "[High] Password guessing from one address: address 203.0.113.7, 25 events since 2026-12-22 17:04 UTC.",
  explain: "Many failed logins from the same IP address, usually against several accounts: a program trying passwords." };

async function alertDesignCard() {
  if (!alerts.style) alerts.style = (await api("GET", "/studio/api/security/alerts")).style;
  const st = { ...alerts.style };
  const msg = h("div");
  const iconSel = h("select", {}, ...Object.entries(ICON_NAMES).map(([v, t]) => h("option", { value: v, ...(st.icon === v ? { selected: true } : {}) }, t)));
  const symbol = h("input", { value: st.symbol, maxlength: 8, placeholder: "! 🛡️ 🤖 🚨" });
  const file = h("input", { type: "file", accept: "image/png,image/jpeg,image/webp,image/gif,image/svg+xml" });
  const color = h("input", { type: "color", value: st.color, style: "width:70px;padding:2px" });
  const title = h("input", { value: st.title, maxlength: 60 });
  const button = h("input", { value: st.button, maxlength: 40 });
  const later = h("input", { value: st.later, maxlength: 40 });
  const minSev = h("select", {}, ...[["critical", "Only critical"], ["high", "High and critical"], ["medium", "Medium and up"], ["low", "Everything"]]
    .map(([v, t]) => h("option", { value: v, ...(st.minSeverity === v ? { selected: true } : {}) }, t)));
  const pos = h("select", {}, h("option", { value: "center", ...(st.position === "center" ? { selected: true } : {}) }, "In the middle (covers the page)"),
    h("option", { value: "corner", ...(st.position === "corner" ? { selected: true } : {}) }, "In a corner"));
  const sound = h("input", { type: "checkbox", checked: st.sound });
  const animate = h("input", { type: "checkbox", checked: st.animate });
  const thumb = h("div", { class: "alert-thumb" });

  const read = () => ({
    ...st, icon: iconSel.value, symbol: symbol.value.trim() || "!", color: color.value, title: title.value.trim() || "Kipora Guard",
    button: button.value.trim() || "See what happened", later: later.value.trim() || "Later",
    minSeverity: minSev.value, position: pos.value, sound: sound.checked, animate: animate.checked,
  });
  const refresh = () => {
    const now = read();
    thumb.replaceChildren(alertIcon(now));
    symbol.parentElement.style.display = now.icon === "symbol" ? "" : "none";
    file.parentElement.style.display = now.icon === "image" ? "" : "none";
  };
  for (const el of [iconSel, symbol, color, title, button, later, minSev, pos, sound, animate]) el.addEventListener("input", refresh);
  file.addEventListener("change", () => {
    const f = file.files[0];
    if (!f) return;
    if (f.size > 300 * 1024) { msg.replaceChildren(h("div", { class: "errors" }, "The picture is too big: at most 300 KB.")); return; }
    const reader = new FileReader();
    reader.onload = () => { st.image = reader.result; msg.replaceChildren(); refresh(); };
    reader.readAsDataURL(f);
  });
  const save = async () => {
    try {
      alerts.style = await api("PUT", "/studio/api/security/alert-style", read());
      msg.replaceChildren(h("div", { class: "notice" }, "Saved. Every admin sees the new pop-up."));
    } catch (e) {
      msg.replaceChildren(h("div", { class: "errors" }, e.message));
    }
  };

  const card = h("div", { class: "card" },
    h("h2", {}, "The alert pop-up"),
    h("p", { class: "hint" }, "When a serious incident opens, Studio shows a pop-up on any tab, with a button that takes you to it. Design it here."),
    h("div", { class: "alert-design" },
      thumb,
      h("div", { class: "grow" },
        h("label", {}, "Picture"), iconSel,
        h("div", {}, h("label", {}, "Symbol or emoji"), symbol),
        h("div", {}, h("label", {}, "Your picture (PNG, JPEG, WebP, GIF or SVG, up to 300 KB)"), file),
        h("label", {}, "Colour"), color)),
    h("div", { class: "row" }, h("div", {}, h("label", {}, "Title"), title), h("div", {}, h("label", {}, "Main button"), button), h("div", {}, h("label", {}, "Second button"), later)),
    h("div", { class: "row" }, h("div", {}, h("label", {}, "Show it for"), minSev), h("div", {}, h("label", {}, "Where"), pos)),
    h("label", {}, sound, " Play a short sound"),
    h("label", {}, animate, " Pulse to catch the eye"),
    msg,
    h("div", { class: "actions" },
      h("button", { onclick: () => showAlert(read(), [EXAMPLE], true) }, "Try it"),
      h("button", { class: "primary", onclick: save }, "Save design")));
  refresh();
  return card;
}

/** A link like /studio#security/inc_... (the button of the pop-up in another system's admin panel) opens that incident. */
async function openLinkedIncident() {
  const m = /^#security\/(inc_[a-f0-9]{16})$/.exec(location.hash);
  if (!m) return;
  history.replaceState(null, "", location.pathname + location.search);
  state.view = "security";
  sec.incident = await api("GET", `/studio/api/security/incidents/${m[1]}`).catch(() => null);
  // You came from that incident's pop-up in another system: Studio does not show it again.
  if (sec.incident) markSeen([{ id: sec.incident.id, notifiedAt: sec.incident.notifiedAt }]);
}
