# @kipora/guard

Kipora Guard watches any system for attacks: failed logins, password guessing, scans for secret files, SQL injection, XSS, path traversal, prompt injection, bots in forms, API keys used from new places. It opens incidents with **fixed rules** (no AI decides), tells the admin at once, and blocks **only what the admin allowed, for a limited time**. The admin decides afterwards. It never changes code, data or settings of the systems it watches.

It is built into [Kipora](https://www.npmjs.com/package/kipora): run `npx kipora` and open **Studio > Security**. This package is also for your own Node.js apps.

## Connect a Node.js app (Express, Connect or node:http)

In Kipora Studio: **Security > What Guard watches > Add a system that sends events**. Then:

```js
import { kiporaGuard } from "@kipora/guard";

const guard = kiporaGuard({
  url: process.env.KIPORA_GUARD_URL,        // http://localhost:4400
  source: process.env.KIPORA_GUARD_SOURCE,  // src_...
  secret: process.env.KIPORA_GUARD_SECRET,  // kgs_... (server only, never in the browser)
  isAdmin: (req) => req.user?.role === "admin", // who gets the alert pop-up
  trustProxy: false,                         // behind your own proxies: how many there are (true = 1)
});

app.use(guard.middleware);
```

It refuses blocked addresses (403), reports errors, 401/403/404/429 and attack-looking addresses in batches, and serves `/kipora-guard/widget.js` and `/kipora-guard/alerts` (admins only). It looks at the form and JSON fields your body parser already read, and sends Guard only the ones that look like an attack; password-like fields are never looked at, and `inspectBodies: false` turns it off. If Kipora is down your app keeps working.

Tell Guard what only your app knows:

```js
guard.report({ type: "login.failed", ip: req.ip, user: email });
guard.report({ type: "user.role-changed", user: email, detail: "Member -> Admin" });
if (guard.isBlocked({ user: email })) return res.status(403).end();
```

## The alert pop-up in your admin panel

```html
<script src="/kipora-guard/widget.js" defer></script>
```

Add `data-token="accessToken"` if your panel keeps a bearer token in localStorage. The design is the one chosen in Studio (robot, shield, your own picture, colour, texts).

## The AI helper (explains, never acts)

In Kipora Studio a model on your own computer (Ollama) explains incidents in plain words, writes a daily digest and can review a project folder read-only. It has no tools: its text is only shown, marked as AI. The fixed rules still decide what is an attack.

```
KIPORA_GUARD_MODEL=ollama/qwen2.5:14b              # explanations and the digest ("off" to turn off)
KIPORA_GUARD_REVIEW_MODEL=ollama/qwen2.5-coder:32b # code review
KIPORA_GUARD_ALLOW_CLOUD=yes                       # only if a cloud model may see incident data and code
```

```
npx kipora guard review <folder> [--ai] [--lang sv]
npx kipora guard digest [--ai]
```

In code: `explainIncident`, `makeDigest`, `reviewFolder` / `runReview` and `reviewMarkdown`, with any `GuardModel` (`{ name, local, generate }`).

Keeping small local models honest: the model only gets facts Guard computed, strict behaviour rules (`HONESTY_RULES`) and temperature 0. `factCheck` then rejects any address, account, path, file name, number or CVE that is not in the facts, and claims of a break-in, a block or a higher severity that the facts do not support (English, Swedish, Spanish). The model is asked once more with its mistakes listed; what is still wrong is removed and reported next to the text. Code-review findings must quote the exact code (Guard checks it is in the file), use one of twelve security categories, and pass a second, sceptical reading.

## Forms

The middlewares look at the form and JSON fields your server received and send Guard only fields that look like an attack, never password-like ones; the request is not changed. In Node, put the middleware after `express.json()` / `express.urlencoded()`.

For bots, add the browser sensor to public pages:

```html
<script src="/kipora-guard/sensor.js" defer></script>
```

It adds a hidden field (`kg_website`) people never fill in, notices forms sent in under 1.5 seconds, and reports to your server (`POST /kipora-guard/sensor`), which adds the visitor's address. It never reads what people type. `data-honeypot="off"` if your server refuses unknown fields.

## Tuning and false alarms

In Studio the admin can change a rule's count, window and severity (or turn it off), keep a false alarm quiet for some days (still recorded, no alert, no block), and gets suggestions computed from their own false alarms. In code: `guard.tuneRule`, `guard.quiet`, `guard.tuningAdvice`.

## Any other language

Sign each call with the source's secret:

```
X-Kipora-Source:    src_...
X-Kipora-Timestamp: <unix seconds>
X-Kipora-Nonce:     <16-64 random letters/digits, new each call>
X-Kipora-Signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<nonce>.<action>.<body>">
```

`POST /guard/events` `{ "events": [...] }`, `POST /guard/check`, `GET /guard/blocks`, `GET /guard/alerts`. For .NET there is the NuGet package `Kipora.Guard`.

MIT licence.
