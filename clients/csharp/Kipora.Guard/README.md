# Kipora.Guard

Kipora Guard for ASP.NET Core (.NET 8 or later). [Kipora Guard](https://github.com/Learsi23/Kipora) watches your app for attacks, tells the admin at once, and blocks only what the admin allowed, for a limited time. This package connects your app to it:

- it refuses addresses that Guard has blocked (403), from a copy of the block list refreshed every 30 seconds;
- it tells Guard about failed logins, rejected tokens, forbidden attempts, scans and attack-looking addresses, in batches;
- it shows Guard's alert pop-up in **your admin panel**, only to admins.

It looks at small form and JSON bodies and sends Guard **only the fields that look like an attack**; password-like fields are never looked at. Turn it off with `KiporaGuard:InspectBodies=false`.

It never changes a request, your app or your data. If Kipora cannot be reached, your app keeps working.

## Set up

1. In Kipora Studio: **Security > What Guard watches > Add a system that sends events**. You get a source id and a secret.
2. Add the package:

```
dotnet add package Kipora.Guard
```

3. Settings (the secret in user secrets or environment variables, never in Git):

```
dotnet user-secrets set "KiporaGuard:Url" "http://localhost:4400"
dotnet user-secrets set "KiporaGuard:Source" "src_..."
dotnet user-secrets set "KiporaGuard:Secret" "kgs_..."
```

Environment variables work too: `KiporaGuard__Url`, `KiporaGuard__Source`, `KiporaGuard__Secret` (or `KIPORA_GUARD_URL`, `KIPORA_GUARD_SOURCE`, `KIPORA_GUARD_SECRET`). Without them Guard is off and nothing changes.

4. In `Program.cs`:

```csharp
using Kipora.Guard;

builder.Services.AddKiporaGuard(builder.Configuration);

var app = builder.Build();
app.UseForwardedHeaders();   // if you are behind a proxy: Guard must see the visitor's address
app.UseKiporaGuard();        // early, before your endpoints
// ... UseAuthentication(), UseAuthorization() ...
app.MapKiporaGuard();        // /kipora-guard/widget.js and /kipora-guard/alerts (role "Admin")
```

## The pop-up in your admin panel

Add one line to your admin pages (not to public pages):

```html
<script src="/kipora-guard/widget.js" defer></script>
```

If your panel signs in with a bearer token kept in localStorage, say which key holds it:

```html
<script src="/kipora-guard/widget.js" data-token="accessToken" defer></script>
```

The design (picture, colour, texts) is the one the admin chose in Kipora Studio. The main button opens the incident in Studio; set `KiporaGuard:AlertLink` (with `{id}`) to send it elsewhere. Only users in the role `KiporaGuard:AdminRole` (default `Admin`) or the policy `KiporaGuard:AdminPolicy` get the alerts.

## Tell Guard what only your app knows

```csharp
// In a login endpoint: a failed login then counts for that account too.
context.SetGuardUser(request.Email);

// After a successful login (Guard notices "it worked right after many failures").
context.ReportToGuard("login.succeeded", request.Email);

// Anything else, from any service:
guard.Report(new GuardEvent("user.role-changed") { User = email, Detail = "Member -> Admin" });

// Before something sensitive: is this account blocked? (no network call)
if (guard.IsBlocked(user: email) is not null) return Results.Forbid();
```

`guard` is `IKiporaGuard`, from dependency injection.

MIT licence.
