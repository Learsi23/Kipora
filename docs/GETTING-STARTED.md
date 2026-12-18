# Kipora Studio and Forge: step by step

This guide takes you from an empty folder to a working API that an AI agent can use safely.
You will:

1. install Kipora and open **Studio**, the web panel;
2. describe a business in your own words (an online shop) and let the **Forge assistant** design the data;
3. generate a real ASP.NET Core API from that design, with its tests;
4. start the API and talk to it through an **agent** that can read freely but must ask you before it changes anything.

No programming is needed for steps 1 to 3. Step 4 uses a few commands that you can copy as they are.

Every command below is for **PowerShell** on Windows. On macOS or Linux they are the same,
except where a note says otherwise.

---

## 0. What you need first

| What | Why | How to check |
| --- | --- | --- |
| [Node.js](https://nodejs.org) 22.5 or newer | runs Kipora | `node -v` |
| [Ollama](https://ollama.com) | runs the AI models on your own computer: nothing leaves it | `ollama list` |
| [Docker Desktop](https://www.docker.com/products/docker-desktop/) | runs the database of the generated API | `docker version` |
| [.NET SDK 10](https://dotnet.microsoft.com/download) | builds and runs the generated API | `dotnet --version` |
| A boilerplate for Forge | the template Forge starts every project from (for the `lear-api` pack: a Lear API boilerplate folder) | it is a folder on your disk |

The models (download once, a few GB each):

```powershell
ollama pull qwen2.5:14b
```

```powershell
ollama pull qwen2.5-coder:32b
```

```powershell
ollama pull all-minilm
```

- `qwen2.5:14b` answers in your agents and in the API agent.
- `qwen2.5-coder:32b` is for the Forge assistant: designing a whole API is a big task and smaller models often fail at it (see [Problems](#problems)).
- `all-minilm` reads the documents you give your agents.

You can use a cloud model instead (Gemini has a free tier, for test data only): see step 2.

---

## 1. Install Kipora in a new folder

Make a folder for your work and open PowerShell in it:

```powershell
mkdir C:\Work\my-shop
```

```powershell
cd C:\Work\my-shop
```

```powershell
npm init -y
```

Install Kipora:

```powershell
npm install kipora
```

> **Before Kipora is on npm** you install it from the packages you build yourself. In the Kipora repository run
> `pnpm pack:local`, then in your folder install every file of `.packages` together:
>
> ```powershell
> $P = "C:\Source\Kipora\.packages"; npm install "$P\kipora-0.1.0.tgz" "$P\kipora-forge-0.1.0.tgz" "$P\kipora-core-0.1.0.tgz" "$P\kipora-ledger-0.1.0.tgz" "$P\kipora-models-0.1.0.tgz" "$P\kipora-server-0.1.0.tgz" "$P\kipora-spec-0.1.0.tgz" "$P\kipora-store-sqlite-0.1.0.tgz"
> ```

Prepare the folder (only once):

```powershell
npx kipora init
```

This creates:

- `kipora-data/`: your agents, conversations and keys. **Keep it; back it up.**
- `kipora-data/admin-key.txt`: your **admin key**. Whoever has it controls your Kipora: never share it,
  never put it in a web page, never commit it.
- `.env`: the settings (which models to use, which folders Forge may write to).

**Just trying it on your own computer?** Use `npx kipora init --dev` instead. The admin key is then the
test key `kip_dev_admin_this_computer_only`, so there is nothing to copy. Everybody knows that key, so
Kipora only starts with it on your own computer (it refuses `--host 0.0.0.0`). When you are done testing,
or before anyone else can reach your Kipora, replace it with a real one:

```powershell
npx kipora key rotate
```

It prints the new key once and saves it in `kipora-data/admin-key.txt`. Restart Kipora; the old key stops working.

---

## 2. Settings (`.env`)

Open `.env` with any text editor. The lines that matter:

```ini
# The models your agents use, in order: if the first fails, the next one answers.
KIPORA_MODELS=ollama/qwen2.5:14b

# The model of the assistants (Studio's agent creator and the Forge assistant).
KIPORA_CREATOR_MODELS=ollama/qwen2.5-coder:32b

# Forge: the ONLY folder where projects may be created, and your boilerplates.
KIPORA_FORGE_ROOT=C:/Work/my-shop/projects
KIPORA_FORGE_BASES=lear-api=C:/Templates/LearApi
```

- `KIPORA_FORGE_ROOT` is a fence: Studio and Forge will not create or touch anything outside it.
  If it is empty, the **Projects** tab is off.
- `KIPORA_FORGE_BASES` says where each template lives, as `name=folder`, several separated by `;`.
  Forge copies the boilerplate the first time, never changes the original.
- With Gemini (free tier, **only with test data**): put your key in `GEMINI_API_KEY=` and use
  `gemini/gemini-2.5-flash` as the first model.

---

## 3. Start Kipora and open Studio

```powershell
npx kipora
```

You will see:

```text
Kipora is running
  Studio:  http://localhost:4400/studio
  Panel:   http://localhost:4400/panel
  Models:  ollama/qwen2.5:14b
  Published agents: none yet
  Projects (Forge): on, in C:/Work/my-shop/projects
```

Open <http://localhost:4400/studio> and paste your admin key (from `kipora-data/admin-key.txt`).
Leave this window open while you work; `Ctrl+C` stops Kipora.

Port 4400 already in use? Start it with `npx kipora --port 4401`.

### The tabs

- **Agents**: chat assistants for your business (they answer customers, collect details, hand over to your team).
  Create one with **Create with the assistant**, try it in **Try it**, then **Publish**.
- **Inbox**: what your agents collected and the conversations handed over to you.
- **Webhooks**: send what agents collect to your other systems.
- **Projects**: Kipora Forge, the API generator. The rest of this guide is about it.

---

## 4. Design the API in your own words

In **Projects**, create a project and describe what you need, the way you would tell a person. For example:

```text
An online shop called FjordWear that sells clothes.
Products have a name, a description, a price in euros, the stock we have and whether they are visible in the shop.
Products belong to a category (a category has a name).
Customers have a name, email and phone number.
A customer places orders. An order has a date, a status (pending, paid, shipped, cancelled) and a total in euros.
Each order has order lines: which product, how many and the price per unit at the time of buying.
Staff can see and change everything. Only admins can delete.
```

The assistant proposes a design: the **entities** (Product, Category, Customer, Order, OrderLine),
their fields and kinds (text, money in EUR, number, yes/no, a choice list for the status),
the relations (an order belongs to a customer) and who may do what.
With a local model this takes a few minutes.

Read it. If something is wrong, just say it: *"a product can have a discount price too"*,
*"customers do not need a phone"*. The assistant changes **only** what you ask, and Studio shows
the difference (what was added, changed or removed) before anything is saved.

What the assistant cannot do, by design: invent fields you did not mention, make writing or deleting
public, or remove something you did not ask to remove. Forge checks every proposal in code,
not only with the model's good will.

**From the console instead** (the same thing, useful for scripts):

```powershell
npx kipora forge assist shop.txt --save shop.forge.json
```

```powershell
npx kipora forge check shop.forge.json
```

`check` prints the whole design: tables, routes, fields, and who can read, write and delete.

---

## 5. Generate the API

In **Projects**, press **Generate**. Or from the console:

```powershell
npx kipora forge generate shop.forge.json --out projects/my-shop-api --verify
```

Forge:

- copies the boilerplate into `projects/my-shop-api` the first time (with its own names, port and secrets id);
- adds each entity: database table, validation, service, endpoints, and **tests**;
- writes a database migration with **row-level security** (each tenant only ever sees its own rows);
- protects every endpoint: nothing is public unless the design says so;
- with `--verify`, builds the project and runs its tests. You should see:

```text
Passed!  - Failed: 0, Passed: 47
Build and tests: OK.
```

**Two choices for the whole project.** In Studio they are the **Options** card of the project
(*Website for your staff* and *API reference page*); in the design file they are these two settings:

| Setting | Values | What it changes |
| --- | --- | --- |
| `"apiDocs"` | `"scalar"` (default), `"swagger"`, `"none"` | The API's reference page: Scalar at `/scalar/v1`, Swagger UI at `/swagger`, or none (the OpenAPI document at `/openapi/v1.json` always stays: the agent reads it). F5 in Visual Studio opens that page. It only exists while developing. |
| `"frontend"` | `"none"` (default), `"razorPages"` | `"razorPages"` adds a website for your staff (`src/<Name>.Web`): sign-in, a list, a form and a delete page for every entity, export and anonymize buttons for personal data, and a **Users** page where administrators add people with a role. It calls the API with the signed-in person's own token and never touches the database, so every rule stays in the API. |

Choose them when the project is first generated: the documentation page is set up then. The website can be
added later (change `"frontend"` and generate again).

**Visual Studio:** open `<Name>.slnx`. With a website, choose the launch profile **API + Web** next to the
start button and press F5: both start, and the browser opens the API's reference page and the website.

**Changing the design later** is safe: edit the design (or ask the assistant) and generate again.
Forge keeps a record of every file it wrote, and **never overwrites a file you edited by hand**:
it tells you which ones it left alone.

---

## 6. Start the generated API

In a **new** PowerShell window (keep Kipora running in the other one):

```powershell
cd C:\Work\my-shop\projects\my-shop-api
```

Start its database (Docker Desktop must be open):

```powershell
docker compose up -d --wait
```

Give the API its administrator and its signing key, **once**. Forge asks you for them and stores them in
your user profile (.NET's user secrets), never in the project folder, so they are never committed by mistake.
Use a real email of yours and a strong password (10 characters or more, with upper and lower case and a
digit; a long passphrase is best). The password is not shown while you type it:

```powershell
npx kipora forge setup .
```

(By hand, the same is three `dotnet user-secrets set` commands in `src\FjordWear.Api`: `Seed:AdminEmail`,
`Seed:AdminPassword` and `Jwt:SigningKey`, 48 random bytes in Base64. The project's `README.md` explains it.)

Start it:

```powershell
dotnet run --project src\FjordWear.Api
```

The API is at <http://localhost:5265>, and its interactive reference at <http://localhost:5265/scalar/v1>
(or `/swagger`, with `"apiDocs": "swagger"`). With `"frontend": "razorPages"`, start the website too, from a third window:

```powershell
cd C:\Work\my-shop\projects\my-shop-api\src\FjordWear.Web
```

```powershell
dotnet run
```

The website is at <http://localhost:5275>. Sign in with the administrator's email and password.
The first start creates the tables, a default tenant, the roles and your administrator.

**Your team.** On the website, **Users** (only administrators see it) adds a person with an email, a name, a
role and a first password; they sign in with it at once. There you also change someone's role or deactivate
them (nothing is deleted; Reactivate undoes it). A new role or a deactivation ends that person's sessions at
once. Without the website, the same is the API's `/api/users` (administrators only).

Every project has its **own database port** (the README says which), so the databases of two projects can
run at the same time. `docker compose down` in the project folder stops it; the data stays.

---

## 7. A key for the agent

The agent never uses your password. It gets an **API key with scopes**: exactly what it may do,
and nothing else. A key is never a role, so it can never become an admin.

| Scope | Allows |
| --- | --- |
| `main:read` | reading the entities of the module `Main` |
| `main:write` | creating and changing them |
| `main:delete` | deleting them |

Create one as the administrator. In PowerShell (the API must be running):

```powershell
$login = Invoke-RestMethod -Method Post http://localhost:5265/api/auth/login -ContentType "application/json" -Body (@{ email = "you@example.com"; password = (Read-Host "Admin password") } | ConvertTo-Json)
```

```powershell
$created = Invoke-RestMethod -Method Post http://localhost:5265/api/api-keys -Headers @{ Authorization = "Bearer $($login.accessToken)" } -ContentType "application/json" -Body (@{ name = "kipora-agent"; scopes = @("main:read", "main:write"); expiresInDays = 30 } | ConvertTo-Json)
```

```powershell
Add-Content C:\Work\my-shop\.env "`nFORGE_API_KEY=$($created.value)"
```

The key is shown **only once**, and the last command saves it straight into your `.env` without printing it.
To take it away, an admin deletes it in `/api/api-keys` and it stops working at once.

---

## 8. Talk to your API

Back in your work folder:

```powershell
cd C:\Work\my-shop
```

```powershell
npx kipora forge agent --api http://localhost:5265 --writes
```

The agent reads the API's own description (its OpenAPI document) and gets one tool per operation:
`list_products`, `create_category`... Then just write:

```text
> Create a category called Shirts

The agent wants to call create_category with:
{ "body": { "name": "Shirts" } }
Allow it? (y/n) y

The category "Shirts" has been created.

> How many categories do we have?
There is 1 category in total.
```

What keeps it safe:

- **Reading** needs no permission. **Every change asks you first**, showing exactly what it will send.
  If you answer anything but yes, or there is nobody to answer, the change is refused.
- **Deleting** is off unless you start it with `--deletes`, and even then every delete asks you.
- Without `--writes` the agent only gets the reading tools.
- The key travels in a header the model never sees, and the agent does not get the key and login endpoints.
- If the key lacks a scope, the API answers 401/403 and the agent tells you it has no permission:
  it does not invent data.

Type `exit` to end. One question without a conversation:
`npx kipora forge agent --api http://localhost:5265 "Which products are out of stock?"`

---

## 9. Personal data (GDPR)

An entity about one person (a customer, a patient) is marked as holding **personal data**. The assistant
marks it, and an email or phone field marks it too. For each one, Forge adds two operations:

| Operation | What it does |
| --- | --- |
| `GET /api/customers/{id}/personal-data` | **Export**: everything stored about that person, plus the ids of the records that point at them (their orders...). The right of access. |
| `DELETE /api/customers/{id}/personal-data` | **Anonymize**: the personal fields are overwritten for good (names become `[erased]`, emails `erased-...@erased.invalid`, optional fields empty). The row stays, so the orders still add up. The right to erasure. |

Also:

- Both actions are written to the **audit log**, without the data itself. The app's database role cannot change or delete those rows.
- An anonymized record shows `anonymizedAt`, and its personal data cannot be written back (the API answers 409).
- **Deleting** a customer also erases their personal data. It is a soft delete (the row is only hidden), so without this the data would stay in the database.
- Only the roles that may delete (usually Admin) can export or anonymize. For the agent, anonymizing counts as a delete: it needs `--deletes` and your yes.

---

## Problems

| What you see | What to do |
| --- | --- |
| `No valid schema was proposed` | The model was too small for a whole design. Use `qwen2.5-coder:32b` (`KIPORA_CREATOR_MODELS` or `--model ollama/qwen2.5-coder:32b`) or a cloud model. `qwen2.5:14b` failed in most of our tries. |
| Studio: `That key is not this Studio's admin key` | Paste the key from `kipora-data/admin-key.txt` of the folder where you started Kipora. `FORGE_API_KEY` is the key of your generated API, not of Studio. |
| `Port 4400 is already in use` | Kipora is already running in another window, or use `--port 4401`. |
| The **Projects** tab is missing | `KIPORA_FORGE_ROOT` is empty in `.env`. Fill it and restart Kipora. |
| `generate` says the base is missing | Add the template's folder to `KIPORA_FORGE_BASES`, or pass `--base <folder>`. |
| The API does not start: signing key | Run `npx kipora forge setup .` in the project folder (step 6). |
| No administrator to log in with | `npx kipora forge setup .` (step 6), then start the API again. It only creates the administrator if none exists yet. |
| The agent says it has no permission | The key lacks that scope (step 7), or it expired or was revoked. |
| The website says `Set Api:BaseUrl` or cannot sign in | Start the API first. `Api:BaseUrl` in the website's `appsettings.json` must be the API's address (`http://localhost:5265`). |
| The API's reference page is blank | A project generated by an older Forge blocks the page's scripts. Generate a new project, or see the change to `SecurityHeadersMiddleware.cs` in the Forge guide. |
| The database port is in use | Another program uses it. Stop it (`docker compose down` in its folder), or change the port in `docker-compose.yml` **and** in `src/<Name>.Api/appsettings.Development.json`. |

## Where things are

| Thing | Where |
| --- | --- |
| Agents, conversations, Studio's keys | `kipora-data/` |
| Settings | `.env` |
| Generated projects | inside `KIPORA_FORGE_ROOT` |
| The design of a project | `forge.json` in the project's folder |
| What Forge wrote (to protect your edits) | the `.forge/` folder in the project (keep it) |
