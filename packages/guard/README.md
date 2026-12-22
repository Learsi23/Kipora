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
  trustProxy: false,                         // true only behind your own proxy
});

app.use(guard.middleware);
```

It refuses blocked addresses (403), reports errors, 401/403/404/429 and attack-looking addresses in batches, and serves `/kipora-guard/widget.js` and `/kipora-guard/alerts` (admins only). Requests are never read, and if Kipora is down your app keeps working.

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
