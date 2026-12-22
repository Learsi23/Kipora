import type { Access, ForgeProject, ResolvedEntity, ResolvedField } from "../../resolve.ts";
import type { GeneratedFile } from "../../pack.ts";
import { camel, lines, requestFields, requestType, responseType, str } from "./csharp.ts";
import { addsAnonymizedAt } from "./entity.ts";
import { defaultRole, USERS_ROUTE } from "./users.ts";

/**
 * The Razor Pages site ("frontend": "razorPages"): screens for people who do not program.
 *
 * It never touches the database. Every page calls the API with the signed-in person's own token,
 * so every rule stays in ONE place, the API: validation, roles, tenants, the audit log. The token
 * lives in an encrypted cookie that only the server reads (the browser never sees it).
 */

export const webDir = (p: ForgeProject) => `src/${p.project}.Web`;

/** "OrderLines" -> "Order lines": how a name reads on a screen. */
const label = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, (_m, a: string, b: string) => `${a} ${b.toLowerCase()}`);
/** "OrderLine" -> "order line", inside a sentence. */
const lower = (name: string) => label(name).toLowerCase();
const webNs = (p: ForgeProject) => `${p.project}.Web`;

/** The roles that may do something, as the API decides it ("public" and "signedIn" mean every role here). */
function rolesOf(p: ForgeProject, a: Access): string[] {
  return a.kind === "policy" ? a.roles : p.roles.map((r) => r.name);
}

/** The text shown for one row of an entity in a list or a drop-down: its first required text field. */
export function displayField(e: ResolvedEntity): ResolvedField | undefined {
  const texts = e.fields.filter((f) => f.csType === "string" && f.kind !== "longText" && f.kind !== "slug");
  return texts.find((f) => f.required) ?? texts[0];
}

/** The columns of a list: the short fields, at most five. */
function columns(e: ResolvedEntity): ResolvedField[] {
  return e.fields.filter((f) => !["longText", "tags", "slug"].includes(f.kind)).slice(0, 5);
}

/** A relation shown as a drop-down: to another entity of the design (not to a user). */
function pickers(p: ForgeProject, e: ResolvedEntity) {
  return e.relations.flatMap((r) => {
    const target = r.toUser ? undefined : p.entities.find((x) => x.name === r.target);
    return target ? [{ relation: r, target }] : [];
  });
}

// ---------------------------------------------------------------- the project

function csprojFile(p: ForgeProject): string {
  return lines(
    '<Project Sdk="Microsoft.NET.Sdk.Web">',
    "",
    "  <PropertyGroup>",
    `    <RootNamespace>${webNs(p)}</RootNamespace>`,
    "  </PropertyGroup>",
    "",
    "</Project>",
    "",
  );
}

function programFile(p: ForgeProject): string {
  const W = webNs(p);
  return lines(
    "using System.Globalization;",
    "",
    `using ${W}.Api;`,
    `using ${W}.Auth;`,
    "",
    "using Microsoft.AspNetCore.Authentication.Cookies;",
    "using Microsoft.AspNetCore.Localization;",
    "",
    "var builder = WebApplication.CreateBuilder(args);",
    "",
    "// The address of the API. This site never talks to the database: every rule",
    "// (validation, roles, tenants, the audit log) stays in the API.",
    'var apiUrl = new Uri(builder.Configuration["Api:BaseUrl"]',
    '    ?? throw new InvalidOperationException("Set Api:BaseUrl in appsettings.json."));',
    "",
    "builder.Services",
    "    .AddAuthentication(CookieAuthenticationDefaults.AuthenticationScheme)",
    "    .AddCookie(options =>",
    "    {",
    '        options.LoginPath = "/Account/Login";',
    '        options.AccessDeniedPath = "/Account/AccessDenied";',
    `        options.Cookie.Name = ${str(`${p.project}.Session`)};`,
    "        options.Cookie.HttpOnly = true;",
    "        options.Cookie.SameSite = SameSiteMode.Strict;",
    "        options.Cookie.SecurePolicy = CookieSecurePolicy.SameAsRequest;",
    "        options.ExpireTimeSpan = TimeSpan.FromHours(8);",
    "        options.SlidingExpiration = true;",
    "        options.EventsType = typeof(SessionEvents);",
    "    });",
    "builder.Services.AddScoped<SessionEvents>();",
    "",
    "builder.Services.AddRazorPages(options =>",
    "{",
    "    // Every page needs a signed-in person, except these three.",
    '    options.Conventions.AuthorizeFolder("/");',
    '    options.Conventions.AllowAnonymousToPage("/Account/Login");',
    '    options.Conventions.AllowAnonymousToPage("/Account/AccessDenied");',
    '    options.Conventions.AllowAnonymousToPage("/Error");',
    "});",
    "",
    "// Two clients for the API. Neither keeps cookies: the clients are shared by everybody,",
    "// and a cookie of one person must never travel with another person's request.",
    "builder.Services.AddHttpContextAccessor();",
    "builder.Services.AddTransient<AccessTokenHandler>();",
    "builder.Services.AddTransient<ClientAddressHandler>();",
    "builder.Services.AddHttpClient<ApiClient>(client => client.BaseAddress = apiUrl)",
    "    .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler { UseCookies = false })",
    "    .AddHttpMessageHandler<ClientAddressHandler>()",
    "    .AddHttpMessageHandler<AccessTokenHandler>();",
    "builder.Services.AddHttpClient<AuthClient>(client => client.BaseAddress = apiUrl)",
    "    .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler { UseCookies = false })",
    "    .AddHttpMessageHandler<ClientAddressHandler>();",
    "",
    "var app = builder.Build();",
    "",
    "if (!app.Environment.IsDevelopment())",
    "{",
    '    app.UseExceptionHandler("/Error");',
    "    app.UseHsts();",
    "}",
    "",
    "// Numbers and dates are written the same way for everybody (12.50, not 12,50),",
    "// the way the number fields of a browser expect them.",
    "// Only this culture: the browser's language (Swedish, Spanish...) does not change it.",
    'var english = CultureInfo.GetCultureInfo("en-US");',
    "app.UseRequestLocalization(new RequestLocalizationOptions",
    "{",
    "    DefaultRequestCulture = new RequestCulture(english),",
    "    SupportedCultures = [english],",
    "    SupportedUICultures = [english],",
    "});",
    "",
    "app.Use(async (context, next) =>",
    "{",
    "    // The page may not be shown inside another site, and loads nothing from other sites.",
    "    var headers = context.Response.Headers;",
    '    headers.XContentTypeOptions = "nosniff";',
    '    headers.XFrameOptions = "DENY";',
    '    headers["Referrer-Policy"] = "no-referrer";',
    `    headers.ContentSecurityPolicy = "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; form-action 'self'";`,
    "    await next(context);",
    "});",
    "",
    "app.UseHttpsRedirection();",
    "app.UseAuthentication();",
    "app.UseAuthorization();",
    "",
    "// Kipora Guard's alert pop-up, for administrators only. This site asks the API with the admin's",
    "// own token and the API asks Kipora: the Guard secret stays in the API, never here or in the browser.",
    `var guardAdmins = new Microsoft.AspNetCore.Authorization.AuthorizationPolicyBuilder()`,
    `    .RequireAssertion(c => ${W}.AppAccess.Can(c.User, ${W}.AppAccess.Users.Manage)).Build();`,
    'app.MapGet("/kipora-guard/widget.js", async (ApiClient api, HttpContext context, CancellationToken cancellationToken) =>',
    "{",
    '    var result = await api.GetTextAsync("kipora-guard/widget.js", cancellationToken);',
    '    context.Response.Headers.CacheControl = "private, max-age=3600";',
    '    return result.IsSuccess ? Results.Text(result.Value, "text/javascript; charset=utf-8") : Results.NotFound();',
    "}).RequireAuthorization(guardAdmins);",
    'app.MapGet("/kipora-guard/alerts", async (ApiClient api, HttpContext context, CancellationToken cancellationToken) =>',
    "{",
    '    var result = await api.GetTextAsync("kipora-guard/alerts", cancellationToken);',
    '    context.Response.Headers.CacheControl = "no-store";',
    '    return result.IsSuccess ? Results.Text(result.Value, "application/json; charset=utf-8") : Results.StatusCode((int)result.Status);',
    "}).RequireAuthorization(guardAdmins);",
    "",
    "// Kipora Guard's browser sensor, on every page: a hidden field only bots fill in, and forms sent faster",
    "// than a person can. Its reports go to the API with the visitor's address (ClientAddressHandler).",
    'app.MapGet("/kipora-guard/sensor.js", async (ApiClient api, HttpContext context, CancellationToken cancellationToken) =>',
    "{",
    '    var result = await api.GetTextAsync("kipora-guard/sensor.js", cancellationToken);',
    '    context.Response.Headers.CacheControl = "public, max-age=3600";',
    '    return result.IsSuccess ? Results.Text(result.Value, "text/javascript; charset=utf-8") : Results.NotFound();',
    "});",
    'app.MapPost("/kipora-guard/sensor", async (ApiClient api, HttpContext context, CancellationToken cancellationToken) =>',
    "{",
    "    if (context.Request.ContentLength is null or > 2048) return Results.BadRequest();",
    "    using var reader = new StreamReader(context.Request.Body);",
    "    var json = await reader.ReadToEndAsync(cancellationToken);",
    '    return Results.StatusCode((int)await api.ForwardJsonAsync("kipora-guard/sensor", json, cancellationToken));',
    "});",
    "",
    "app.MapStaticAssets();",
    "app.MapRazorPages().WithStaticAssets();",
    "",
    "await app.RunAsync();",
    "",
  );
}

function appSettingsFile(): string {
  return lines(
    "{",
    '  "Logging": {',
    '    "LogLevel": {',
    '      "Default": "Information",',
    '      "Microsoft.AspNetCore": "Warning"',
    "    }",
    "  },",
    '  "AllowedHosts": "*",',
    '  "Api": {',
    '    "BaseUrl": "http://localhost:5265"',
    "  }",
    "}",
    "",
  );
}

function launchSettingsFile(): string {
  return lines(
    "{",
    '  "$schema": "https://json.schemastore.org/launchsettings.json",',
    '  "profiles": {',
    '    "http": {',
    '      "commandName": "Project",',
    '      "dotnetRunMessages": true,',
    '      "launchBrowser": true,',
    '      "applicationUrl": "http://localhost:5275",',
    '      "environmentVariables": {',
    '        "ASPNETCORE_ENVIRONMENT": "Development"',
    "      }",
    "    },",
    '    "https": {',
    '      "commandName": "Project",',
    '      "dotnetRunMessages": true,',
    '      "launchBrowser": true,',
    '      "applicationUrl": "https://localhost:7275;http://localhost:5275",',
    '      "environmentVariables": {',
    '        "ASPNETCORE_ENVIRONMENT": "Development"',
    "      }",
    "    }",
    "  }",
    "}",
    "",
  );
}

// ---------------------------------------------------------------- talking to the API

function apiClientFile(p: ForgeProject): string {
  return lines(
    "using System.Net;",
    "using System.Net.Http.Json;",
    "",
    `namespace ${webNs(p)}.Api;`,
    "",
    "/// <summary>",
    "/// Calls the API as the signed-in person (AccessTokenHandler adds their token), and turns",
    "/// every answer into an ApiResult: the value, or what went wrong.",
    "/// </summary>",
    "public sealed class ApiClient(HttpClient http)",
    "{",
    "    public async Task<ApiResult<T>> GetAsync<T>(string path, CancellationToken cancellationToken)",
    "    {",
    "        using var response = await http.GetAsync(new Uri(path, UriKind.Relative), cancellationToken);",
    "        return await ApiResult.ReadAsync<T>(response, cancellationToken);",
    "    }",
    "",
    "    /// <summary>The answer as it came (a JSON file to download).</summary>",
    "    public async Task<ApiResult<string>> GetTextAsync(string path, CancellationToken cancellationToken)",
    "    {",
    "        using var response = await http.GetAsync(new Uri(path, UriKind.Relative), cancellationToken);",
    "        return response.IsSuccessStatusCode",
    "            ? ApiResult.Success(await response.Content.ReadAsStringAsync(cancellationToken))",
    "            : await ApiResult.ReadAsync<string>(response, cancellationToken);",
    "    }",
    "",
    "    public async Task<ApiResult<T>> PostAsync<T>(string path, object body, CancellationToken cancellationToken)",
    "    {",
    "        using var response = await http.PostAsJsonAsync(new Uri(path, UriKind.Relative), body, cancellationToken);",
    "        return await ApiResult.ReadAsync<T>(response, cancellationToken);",
    "    }",
    "",
    "    /// <summary>Passes a small JSON body on as it came (Kipora Guard's browser sensor). Returns the API's status.</summary>",
    "    public async Task<HttpStatusCode> ForwardJsonAsync(string path, string json, CancellationToken cancellationToken)",
    "    {",
    '        using var content = new StringContent(json, System.Text.Encoding.UTF8, "application/json");',
    "        using var response = await http.PostAsync(new Uri(path, UriKind.Relative), content, cancellationToken);",
    "        return response.StatusCode;",
    "    }",
    "",
    "    public async Task<ApiResult<T>> PutAsync<T>(string path, object body, CancellationToken cancellationToken)",
    "    {",
    "        using var response = await http.PutAsJsonAsync(new Uri(path, UriKind.Relative), body, cancellationToken);",
    "        return await ApiResult.ReadAsync<T>(response, cancellationToken);",
    "    }",
    "",
    "    /// <summary>A POST without a body, for an action that answers 204 No Content (reactivate).</summary>",
    "    public async Task<ApiResult<bool>> PostAsync(string path, CancellationToken cancellationToken)",
    "    {",
    "        using var response = await http.PostAsync(new Uri(path, UriKind.Relative), content: null, cancellationToken);",
    "        return response.StatusCode == HttpStatusCode.NoContent",
    "            ? ApiResult.Success(true)",
    "            : await ApiResult.ReadAsync<bool>(response, cancellationToken);",
    "    }",
    "",
    "    public async Task<ApiResult<bool>> DeleteAsync(string path, CancellationToken cancellationToken)",
    "    {",
    "        using var response = await http.DeleteAsync(new Uri(path, UriKind.Relative), cancellationToken);",
    "        return response.StatusCode == HttpStatusCode.NoContent",
    "            ? ApiResult.Success(true)",
    "            : await ApiResult.ReadAsync<bool>(response, cancellationToken);",
    "    }",
    "}",
    "",
  );
}

function apiResultFile(p: ForgeProject): string {
  return lines(
    "using System.Net;",
    "using System.Net.Http.Json;",
    "",
    `namespace ${webNs(p)}.Api;`,
    "",
    "/// <summary>What the API answered: the value when it worked, otherwise the status, a message and the errors per field.</summary>",
    "public sealed record ApiResult<T>(",
    "    T? Value,",
    "    HttpStatusCode Status,",
    "    string? Message,",
    "    IReadOnlyDictionary<string, string[]> Errors)",
    "{",
    "    public bool IsSuccess => (int)Status is >= 200 and < 300;",
    "}",
    "",
    "public static class ApiResult",
    "{",
    "    private static readonly Dictionary<string, string[]> NoErrors = [];",
    "",
    "    public static ApiResult<T> Success<T>(T value) => new(value, HttpStatusCode.OK, null, NoErrors);",
    "",
    "    public static async Task<ApiResult<T>> ReadAsync<T>(HttpResponseMessage response, CancellationToken cancellationToken)",
    "    {",
    "        if (response.IsSuccessStatusCode)",
    "        {",
    "            var value = await response.Content.ReadFromJsonAsync<T>(cancellationToken);",
    "            return new(value, response.StatusCode, null, NoErrors);",
    "        }",
    "",
    "        // The API explains its errors as \"problem details\": a title, a detail, and the errors per field.",
    "        Problem? problem = null;",
    '        if (response.Content.Headers.ContentType?.MediaType?.Contains("json", StringComparison.OrdinalIgnoreCase) == true)',
    "        {",
    "            problem = await response.Content.ReadFromJsonAsync<Problem>(cancellationToken);",
    "        }",
    "",
    "        return new(default, response.StatusCode, problem?.Detail ?? problem?.Title, problem?.Errors ?? NoErrors);",
    "    }",
    "",
    "    private sealed record Problem(string? Title, string? Detail, Dictionary<string, string[]>? Errors);",
    "}",
    "",
  );
}

function accessTokenHandlerFile(p: ForgeProject): string {
  const W = webNs(p);
  return lines(
    "using System.Net.Http.Headers;",
    "",
    `using ${W}.Auth;`,
    "",
    `namespace ${W}.Api;`,
    "",
    "/// <summary>Adds the signed-in person's token to every call to the API, so the API decides what they may do.</summary>",
    "public sealed class AccessTokenHandler(IHttpContextAccessor accessor) : DelegatingHandler",
    "{",
    "    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)",
    "    {",
    "        var token = accessor.HttpContext?.User.FindFirst(SessionClaims.AccessToken)?.Value;",
    "        if (token is not null)",
    "        {",
    '            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);',
    "        }",
    "",
    "        return base.SendAsync(request, cancellationToken);",
    "    }",
    "}",
    "",
  );
}

function clientAddressHandlerFile(p: ForgeProject): string {
  return lines(
    `namespace ${webNs(p)}.Api;`,
    "",
    "/// <summary>",
    "/// Tells the API who is really asking. Every call comes from this site's server, so without",
    "/// this the API would count the sign-ins of the whole shop as one person, and its limit",
    "/// (a few sign-ins a minute per address) would lock everybody out. The API believes this",
    "/// header only from addresses it trusts (this computer, or ReverseProxy:TrustedNetworks).",
    "/// </summary>",
    "public sealed class ClientAddressHandler(IHttpContextAccessor accessor) : DelegatingHandler",
    "{",
    "    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)",
    "    {",
    "        var address = accessor.HttpContext?.Connection.RemoteIpAddress;",
    "        if (address is not null)",
    "        {",
    '            request.Headers.Add("X-Forwarded-For", address.ToString());',
    "        }",
    "",
    "        return base.SendAsync(request, cancellationToken);",
    "    }",
    "}",
    "",
  );
}

function authClientFile(p: ForgeProject): string {
  return lines(
    "using System.Net.Http.Json;",
    "",
    `namespace ${webNs(p)}.Auth;`,
    "",
    "/// <summary>",
    "/// Signs in, renews and signs out through the API. The API hands its refresh token out as a",
    "/// cookie; this site keeps it inside its own encrypted session cookie, never in the browser's reach.",
    "/// </summary>",
    "public sealed class AuthClient(HttpClient http)",
    "{",
    '    private const string RefreshCookie = "refresh_token";',
    "",
    "    /// <summary>True when the API refused the last login because of too many attempts (429).</summary>",
    "    public bool TooManyAttempts { get; private set; }",
    "",
    "    public async Task<SignedIn?> LoginAsync(string email, string password, CancellationToken cancellationToken)",
    "    {",
    "        using var response = await http.PostAsJsonAsync(",
    '            new Uri("/api/auth/login", UriKind.Relative), new LoginRequest(email, password), cancellationToken);',
    "        TooManyAttempts = response.StatusCode == System.Net.HttpStatusCode.TooManyRequests;",
    "        return await ReadAsync(response, cancellationToken);",
    "    }",
    "",
    "    public async Task<SignedIn?> RefreshAsync(string refreshToken, CancellationToken cancellationToken)",
    "    {",
    '        using var request = new HttpRequestMessage(HttpMethod.Post, new Uri("/api/auth/refresh-token", UriKind.Relative));',
    '        request.Headers.Add("Cookie", $"{RefreshCookie}={refreshToken}");',
    "        using var response = await http.SendAsync(request, cancellationToken);",
    "        return await ReadAsync(response, cancellationToken);",
    "    }",
    "",
    "    public async Task LogoutAsync(string refreshToken, CancellationToken cancellationToken)",
    "    {",
    '        using var request = new HttpRequestMessage(HttpMethod.Post, new Uri("/api/auth/logout", UriKind.Relative));',
    '        request.Headers.Add("Cookie", $"{RefreshCookie}={refreshToken}");',
    "        using var response = await http.SendAsync(request, cancellationToken);",
    "    }",
    "",
    "    private static async Task<SignedIn?> ReadAsync(HttpResponseMessage response, CancellationToken cancellationToken)",
    "    {",
    "        if (!response.IsSuccessStatusCode)",
    "        {",
    "            return null;",
    "        }",
    "",
    "        var auth = await response.Content.ReadFromJsonAsync<AuthResponse>(cancellationToken);",
    '        var refresh = response.Headers.TryGetValues("Set-Cookie", out var cookies)',
    "            ? cookies.Select(c => c.Split(';')[0])",
    '                .Where(c => c.StartsWith(RefreshCookie + "=", StringComparison.Ordinal))',
    "                .Select(c => c[(RefreshCookie.Length + 1)..])",
    "                .FirstOrDefault()",
    "            : null;",
    "",
    "        return auth is null || refresh is null ? null : new SignedIn(auth, refresh);",
    "    }",
    "}",
    "",
    "public sealed record LoginRequest(string Email, string Password);",
    "",
    "public sealed record AuthResponse(string AccessToken, int ExpiresInSeconds, UserResponse User);",
    "",
    "public sealed record UserResponse(Guid Id, string Email, string FullName, IReadOnlyCollection<string> Roles);",
    "",
    "/// <summary>What a sign-in gives: the API's answer and its refresh token.</summary>",
    "public sealed record SignedIn(AuthResponse Auth, string RefreshToken);",
    "",
  );
}

function sessionFile(p: ForgeProject): string {
  return lines(
    "using System.Globalization;",
    "using System.Security.Claims;",
    "",
    "using Microsoft.AspNetCore.Authentication;",
    "using Microsoft.AspNetCore.Authentication.Cookies;",
    "",
    `namespace ${webNs(p)}.Auth;`,
    "",
    "/// <summary>The names of what the session cookie keeps besides the person's name and roles.</summary>",
    "public static class SessionClaims",
    "{",
    '    public const string AccessToken = "access_token";',
    '    public const string ExpiresAt = "access_token_expires_at";',
    '    public const string RefreshToken = "refresh_token";',
    "",
    "    /// <summary>The signed-in person, as this site remembers them in its encrypted cookie.</summary>",
    "    public static ClaimsPrincipal ToPrincipal(SignedIn signedIn, DateTimeOffset now)",
    "    {",
    "        var user = signedIn.Auth.User;",
    "        var expiresAt = now.AddSeconds(signedIn.Auth.ExpiresInSeconds).ToUnixTimeSeconds();",
    "        var claims = new List<Claim>",
    "        {",
    "            new(ClaimTypes.NameIdentifier, user.Id.ToString()),",
    "            new(ClaimTypes.Name, user.FullName),",
    "            new(ClaimTypes.Email, user.Email),",
    "            new(AccessToken, signedIn.Auth.AccessToken),",
    "            new(ExpiresAt, expiresAt.ToString(CultureInfo.InvariantCulture)),",
    "            new(RefreshToken, signedIn.RefreshToken),",
    "        };",
    "        claims.AddRange(user.Roles.Select(role => new Claim(ClaimTypes.Role, role)));",
    "",
    "        return new ClaimsPrincipal(new ClaimsIdentity(claims, CookieAuthenticationDefaults.AuthenticationScheme));",
    "    }",
    "}",
    "",
    "/// <summary>",
    "/// Runs on every request with a session: a minute before the API's token runs out, it asks the",
    "/// API for a new one. If the API says no (the person was removed, signed out elsewhere...),",
    "/// the session ends and the person signs in again.",
    "/// </summary>",
    "public sealed class SessionEvents(AuthClient auth, TimeProvider clock) : CookieAuthenticationEvents",
    "{",
    "    public override async Task ValidatePrincipal(CookieValidatePrincipalContext context)",
    "    {",
    "        var principal = context.Principal;",
    "        var expires = principal?.FindFirst(SessionClaims.ExpiresAt)?.Value;",
    "        var refresh = principal?.FindFirst(SessionClaims.RefreshToken)?.Value;",
    "        var now = clock.GetUtcNow();",
    "",
    "        if (expires is not null",
    "            && long.TryParse(expires, NumberStyles.Integer, CultureInfo.InvariantCulture, out var seconds)",
    "            && DateTimeOffset.FromUnixTimeSeconds(seconds) > now.AddMinutes(1))",
    "        {",
    "            return;",
    "        }",
    "",
    "        var renewed = refresh is null ? null : await auth.RefreshAsync(refresh, context.HttpContext.RequestAborted);",
    "        if (renewed is null)",
    "        {",
    "            context.RejectPrincipal();",
    "            await context.HttpContext.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);",
    "            return;",
    "        }",
    "",
    "        context.ReplacePrincipal(SessionClaims.ToPrincipal(renewed, now));",
    "        context.ShouldRenew = true;",
    "    }",
    "}",
    "",
  );
}

// ---------------------------------------------------------------- shared pages

function accessFile(p: ForgeProject): string {
  const entities = p.entities.map((e) => lines(
    `    public static class ${e.plural}`,
    "    {",
    `        public const string Read = ${str(rolesOf(p, e.access.read).join(","))};`,
    `        public const string Write = ${str(rolesOf(p, e.access.write).join(","))};`,
    `        public const string Delete = ${str(rolesOf(p, e.access.delete).join(","))};`,
    "    }",
  ));
  return lines(
    "using System.Security.Claims;",
    "",
    `namespace ${webNs(p)};`,
    "",
    "/// <summary>",
    "/// Generated by Kipora Forge. Who may see each screen: the same roles the API checks.",
    "/// The API checks again on every call, so a page shown by mistake still cannot change anything.",
    "/// </summary>",
    "public static class AppAccess",
    "{",
    "    /// <summary>Whether the person has one of the roles (\"Admin,Staff\").</summary>",
    "    public static bool Can(ClaimsPrincipal user, string roles) =>",
    "        roles.Split(',').Any(user.IsInRole);",
    "",
    "    /// <summary>The people who sign in: only administrators manage them.</summary>",
    "    public static class Users",
    "    {",
    '        public const string Manage = "Admin";',
    "",
    "        /// <summary>The roles a person can be given, as forge.json lists them.</summary>",
    `        public static readonly IReadOnlyList<string> Roles = [${p.roles.map((r) => str(r.name)).join(", ")}];`,
    "    }",
    entities.length ? "" : null,
    entities.join("\n\n"),
    "}",
    "",
  );
}

function apiPageModelFile(p: ForgeProject): string {
  const W = webNs(p);
  return lines(
    "using System.Net;",
    "",
    `using ${W}.Api;`,
    "",
    "using Microsoft.AspNetCore.Authentication;",
    "using Microsoft.AspNetCore.Authentication.Cookies;",
    "using Microsoft.AspNetCore.Mvc;",
    "using Microsoft.AspNetCore.Mvc.RazorPages;",
    "",
    `namespace ${W}.Pages;`,
    "",
    "/// <summary>What every page does when the API says no.</summary>",
    "public abstract class ApiPageModel : PageModel",
    "{",
    "    /// <summary>A message for the whole page (\"Other records still point at it\").</summary>",
    "    public string? Problem { get; protected set; }",
    "",
    "    /// <summary>",
    "    /// Signed out (401): sign in again. Not allowed (403): the \"no access\" page. Not found (404): 404.",
    "    /// Wrong data (400) or a conflict (409): the errors go next to their fields and the page shows again.",
    "    /// </summary>",
    "    protected async Task<IActionResult> FailedAsync<T>(ApiResult<T> result, string formPrefix = \"Input\")",
    "    {",
    "        switch (result.Status)",
    "        {",
    "            case HttpStatusCode.Unauthorized:",
    "                await HttpContext.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);",
    '                return RedirectToPage("/Account/Login");',
    "            case HttpStatusCode.Forbidden:",
    "                return Forbid();",
    "            case HttpStatusCode.NotFound:",
    "                return NotFound();",
    "            default:",
    "                foreach (var (field, messages) in result.Errors)",
    "                {",
    "                    foreach (var message in messages)",
    "                    {",
    '                        ModelState.AddModelError($"{formPrefix}.{field}", message);',
    "                    }",
    "                }",
    "",
    '                Problem = result.Message ?? "Something went wrong. Try again.";',
    "                return Page();",
    "        }",
    "    }",
    "}",
    "",
  );
}

function viewImportsFile(p: ForgeProject): string {
  const W = webNs(p);
  return lines(
    `@using ${W}`,
    `@using ${W}.Models`,
    `@using ${W}.Pages`,
    `@namespace ${W}.Pages`,
    "@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers",
    "",
  );
}

function layoutFile(p: ForgeProject): string {
  const nav = p.entities.map((e) =>
    `            @if (AppAccess.Can(User, AppAccess.${e.plural}.Read)) { <a asp-page="/${e.plural}/Index">${label(e.plural)}</a> }`);
  return lines(
    "<!DOCTYPE html>",
    '<html lang="en">',
    "<head>",
    '    <meta charset="utf-8" />',
    '    <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    `    <title>@ViewData["Title"] · ${p.project}</title>`,
    '    <link rel="stylesheet" href="~/css/site.css" asp-append-version="true" />',
    "</head>",
    "<body>",
    "    <header>",
    `        <a class="brand" asp-page="/Index">${p.project}</a>`,
    "        @if (User.Identity?.IsAuthenticated == true)",
    "        {",
    "            <nav>",
    nav,
    '            @if (AppAccess.Can(User, AppAccess.Users.Manage)) { <a asp-page="/Users/Index">Users</a> }',
    "            </nav>",
    '            <form method="post" asp-page="/Account/Logout" class="signout">',
    "                <span>@User.Identity.Name</span>",
    '                <button type="submit">Sign out</button>',
    "            </form>",
    "        }",
    "    </header>",
    "    <main>",
    "        @RenderBody()",
    "    </main>",
    "    @* Kipora Guard's sensor: notices bots in forms. It reads nothing people type. *@",
    '    <script src="/kipora-guard/sensor.js" defer></script>',
    "    @if (AppAccess.Can(User, AppAccess.Users.Manage))",
    "    {",
    "        @* Kipora Guard: a pop-up when someone attacks the API. Only administrators get it. *@",
    '        <script src="/kipora-guard/widget.js" defer></script>',
    "    }",
    "</body>",
    "</html>",
    "",
  );
}

function siteCss(): string {
  return lines(
    ":root { --ink: #1f2933; --muted: #616e7c; --line: #d9e2ec; --accent: #2f6f4f; --bad: #b42318; --bg: #f7f9fb; }",
    "* { box-sizing: border-box; }",
    "body { margin: 0; font-family: system-ui, sans-serif; color: var(--ink); background: var(--bg); }",
    "header { display: flex; gap: 1.5rem; align-items: center; padding: .75rem 1.5rem; background: #fff; border-bottom: 1px solid var(--line); }",
    "header .brand { font-weight: 700; color: var(--accent); text-decoration: none; }",
    "header nav { display: flex; gap: 1rem; flex: 1; }",
    "header nav a { color: var(--ink); text-decoration: none; }",
    ".signout { display: flex; gap: .75rem; align-items: center; color: var(--muted); }",
    "main { max-width: 64rem; margin: 2rem auto; padding: 0 1.5rem; }",
    "h1 { margin-top: 0; }",
    ".bar { display: flex; gap: .75rem; align-items: center; margin-bottom: 1rem; }",
    ".bar form { display: flex; gap: .5rem; flex: 1; }",
    "table { width: 100%; border-collapse: collapse; background: #fff; }",
    "th, td { text-align: left; padding: .5rem .75rem; border-bottom: 1px solid var(--line); }",
    ".field { display: flex; flex-direction: column; gap: .25rem; margin-bottom: 1rem; max-width: 32rem; }",
    ".field.check { flex-direction: row; align-items: center; gap: .5rem; }",
    "input, select, textarea { font: inherit; padding: .45rem .6rem; border: 1px solid var(--line); border-radius: .35rem; }",
    "textarea { min-height: 6rem; }",
    "fieldset { border: 0; padding: 0; margin: 0; }",
    "button, .button { font: inherit; padding: .45rem .9rem; border-radius: .35rem; border: 1px solid var(--accent); background: var(--accent); color: #fff; cursor: pointer; text-decoration: none; }",
    "button.secondary, .button.secondary { background: #fff; color: var(--accent); }",
    "button.danger { background: var(--bad); border-color: var(--bad); }",
    ".error, .problem { color: var(--bad); }",
    ".problem { padding: .75rem; border: 1px solid var(--bad); border-radius: .35rem; background: #fff; }",
    ".muted { color: var(--muted); }",
    ".pager { display: flex; gap: .75rem; align-items: center; margin-top: 1rem; }",
    ".cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(12rem, 1fr)); gap: 1rem; }",
    "form.inline { display: inline-flex; gap: .5rem; align-items: center; margin: 0; }",
    ".cards a { padding: 1rem; background: #fff; border: 1px solid var(--line); border-radius: .5rem; color: var(--ink); text-decoration: none; }",
    "",
  );
}

function homePages(p: ForgeProject): GeneratedFile[] {
  const W = webNs(p);
  const dir = `${webDir(p)}/Pages`;
  const cards = p.entities.map((e) =>
    `    @if (AppAccess.Can(User, AppAccess.${e.plural}.Read)) { <a asp-page="/${e.plural}/Index">${label(e.plural)}</a> }`);
  return [
    { path: `${dir}/_ViewImports.cshtml`, content: viewImportsFile(p) },
    { path: `${dir}/_ViewStart.cshtml`, content: '@{\n    Layout = "_Layout";\n}\n' },
    { path: `${dir}/Shared/_Layout.cshtml`, content: layoutFile(p) },
    { path: `${dir}/ApiPageModel.cs`, content: apiPageModelFile(p) },
    {
      path: `${dir}/Index.cshtml`,
      content: lines(
        "@page",
        '@{ ViewData["Title"] = "Start"; }',
        "",
        "<h1>Welcome, @User.Identity?.Name</h1>",
        '<p class="muted">What do you want to work with?</p>',
        '<div class="cards">',
        cards,
        '    @if (AppAccess.Can(User, AppAccess.Users.Manage)) { <a asp-page="/Users/Index">Users</a> }',
        "</div>",
        "",
      ),
    },
    {
      path: `${dir}/Error.cshtml`,
      content: lines(
        "@page",
        '@{ ViewData["Title"] = "Error"; }',
        "",
        "<h1>Something went wrong</h1>",
        "<p>Try again in a moment. If it keeps happening, tell the person who runs this site.</p>",
        "",
      ),
    },
    {
      path: `${dir}/Account/AccessDenied.cshtml`,
      content: lines(
        "@page",
        '@{ ViewData["Title"] = "No access"; }',
        "",
        "<h1>No access</h1>",
        "<p>Your role does not allow this. Ask an administrator if you need it.</p>",
        '<p><a asp-page="/Index">Back to the start</a></p>',
        "",
      ),
    },
    {
      path: `${dir}/Account/Login.cshtml`,
      content: lines(
        "@page",
        "@model LoginModel",
        '@{ ViewData["Title"] = "Sign in"; }',
        "",
        "<h1>Sign in</h1>",
        "",
        '<form method="post">',
        '    <div asp-validation-summary="ModelOnly" class="error"></div>',
        '    <div class="field">',
        '        <label asp-for="Email">Email</label>',
        '        <input asp-for="Email" type="email" autocomplete="username" required />',
        "    </div>",
        '    <div class="field">',
        '        <label asp-for="Password">Password</label>',
        '        <input asp-for="Password" type="password" autocomplete="current-password" required />',
        "    </div>",
        '    <input type="hidden" asp-for="ReturnUrl" />',
        '    <button type="submit">Sign in</button>',
        "</form>",
        "",
      ),
    },
    {
      path: `${dir}/Account/Login.cshtml.cs`,
      content: lines(
        `using ${W}.Auth;`,
        "",
        "using Microsoft.AspNetCore.Authentication;",
        "using Microsoft.AspNetCore.Authentication.Cookies;",
        "using Microsoft.AspNetCore.Mvc;",
        "using Microsoft.AspNetCore.Mvc.RazorPages;",
        "",
        `namespace ${W}.Pages.Account;`,
        "",
        "/// <summary>Signs in through the API: this site never sees or keeps passwords.</summary>",
        "public sealed class LoginModel(AuthClient auth, TimeProvider clock) : PageModel",
        "{",
        "    [BindProperty]",
        "    public string Email { get; set; } = string.Empty;",
        "",
        "    [BindProperty]",
        "    public string Password { get; set; } = string.Empty;",
        "",
        "    [BindProperty(SupportsGet = true)]",
        "    public string? ReturnUrl { get; set; }",
        "",
        "    public async Task<IActionResult> OnPostAsync(CancellationToken cancellationToken)",
        "    {",
        "        var signedIn = await auth.LoginAsync(Email, Password, cancellationToken);",
        "        if (signedIn is null)",
        "        {",
        "            // The same words whatever was wrong: nobody learns which emails exist.",
        "            // Too many attempts is said as it is: it tells nothing about the account.",
        '            ModelState.AddModelError(string.Empty, auth.TooManyAttempts ? "Too many attempts. Wait a minute and try again." : "Wrong email or password.");',
        "            return Page();",
        "        }",
        "",
        "        await HttpContext.SignInAsync(",
        "            CookieAuthenticationDefaults.AuthenticationScheme,",
        "            SessionClaims.ToPrincipal(signedIn, clock.GetUtcNow()));",
        "",
        "        // Only an address of this site: a link from outside cannot send the person elsewhere.",
        '        return LocalRedirect(Url.IsLocalUrl(ReturnUrl) ? ReturnUrl : "/");',
        "    }",
        "}",
        "",
      ),
    },
    {
      path: `${dir}/Account/Logout.cshtml`,
      content: "@page\n@model LogoutModel\n",
    },
    {
      path: `${dir}/Account/Logout.cshtml.cs`,
      content: lines(
        `using ${W}.Auth;`,
        "",
        "using Microsoft.AspNetCore.Authentication;",
        "using Microsoft.AspNetCore.Authentication.Cookies;",
        "using Microsoft.AspNetCore.Mvc;",
        "using Microsoft.AspNetCore.Mvc.RazorPages;",
        "",
        `namespace ${W}.Pages.Account;`,
        "",
        "/// <summary>Signs out here and in the API (its refresh token stops working too).</summary>",
        "public sealed class LogoutModel(AuthClient auth) : PageModel",
        "{",
        "    // Only a form (POST) signs out: a link on another site cannot sign anybody out.",
        '    public IActionResult OnGet() => RedirectToPage("/Index");',
        "",
        "    public async Task<IActionResult> OnPostAsync(CancellationToken cancellationToken)",
        "    {",
        "        var refresh = User.FindFirst(SessionClaims.RefreshToken)?.Value;",
        "        if (refresh is not null)",
        "        {",
        "            await auth.LogoutAsync(refresh, cancellationToken);",
        "        }",
        "",
        "        await HttpContext.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);",
        '        return RedirectToPage("/Account/Login");',
        "    }",
        "}",
        "",
      ),
    },
  ];
}

// ---------------------------------------------------------------- one entity

/** The type of a field in the form: everything may be empty while a person types. */
function formType(f: ResolvedField): string {
  if (f.kind === "tags") return "string?";
  if (f.kind === "yesNo") return "bool";
  if (f.kind === "dateTime") return "DateTime?";
  if (f.csType === "string") return "string?";
  return `${f.csType}?`;
}

function toRequestValue(f: ResolvedField): string {
  const v = f.name;
  if (f.kind === "tags") return `${v}?.Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries) ?? []`;
  if (f.kind === "dateTime") return `${v} is { } ${camel(v)} ? new DateTimeOffset(DateTime.SpecifyKind(${camel(v)}, DateTimeKind.Utc)) : null`;
  if (f.csType === "string" && f.required) return `${v} ?? string.Empty`;
  return v;
}

function fromResponseValue(f: ResolvedField): string {
  const v = `item.${f.name}`;
  if (f.kind === "tags") return `string.Join(", ", ${v})`;
  if (f.kind === "dateTime") return f.nullable ? `${v}?.UtcDateTime` : `${v}.UtcDateTime`;
  if (f.kind === "yesNo") return v;
  return v;
}

function modelsFile(p: ForgeProject, e: ResolvedEntity): string {
  const enums = e.fields.filter((f) => f.enum).map((f) => lines(
    `[JsonConverter(typeof(JsonStringEnumConverter<${f.enum!.name}>))]`,
    `public enum ${f.enum!.name}`,
    "{",
    f.enum!.members.map((m, i, all) => `    ${m.name}${i < all.length - 1 ? "," : ""}`),
    "}",
  ));
  const response = [
    "Guid Id",
    ...e.fields.map((f) => `${responseType(f)} ${f.name}`),
    ...e.relations.map((r) => `Guid${r.required ? "" : "?"} ${r.foreignKey}`),
    "DateTimeOffset CreatedAt",
    "DateTimeOffset? UpdatedAt",
    ...(addsAnonymizedAt(e) ? ["DateTimeOffset? AnonymizedAt"] : []),
  ];
  const fields = requestFields(e);
  const request = [...fields.map((f) => `${requestType(f)} ${f.name}`), ...e.relations.map((r) => `Guid? ${r.foreignKey}`)];
  const record = (name: string, params: string[]) =>
    params.length ? `public sealed record ${name}(\n${params.map((x) => "    " + x).join(",\n")});` : `public sealed record ${name};`;
  const props = [
    ...fields.map((f) => `    public ${formType(f)} ${f.name} { get; set; }`),
    ...e.relations.map((r) => `    public Guid? ${r.foreignKey} { get; set; }`),
  ];
  const toRequest = [...fields.map(toRequestValue), ...e.relations.map((r) => r.foreignKey)];
  const fromResponse = [
    ...fields.map((f) => `${f.name} = ${fromResponseValue(f)}`),
    ...e.relations.map((r) => `${r.foreignKey} = item.${r.foreignKey}`),
  ];

  return lines(
    enums.length ? "using System.Text.Json.Serialization;\n" : null,
    `namespace ${webNs(p)}.Models;`,
    "",
    enums.length ? enums.join("\n\n") + "\n" : null,
    `/// <summary>One ${camel(e.name)} as the API sends it.</summary>`,
    record(`${e.name}Response`, response),
    "",
    `/// <summary>What the API expects to create or change a ${camel(e.name)}.</summary>`,
    record(`${e.name}Request`, request),
    "",
    `/// <summary>The form on the screen. Empty fields are allowed while typing: the API says what is missing.</summary>`,
    `public sealed class ${e.name}Form`,
    "{",
    props.join("\n\n"),
    "",
    `    public ${e.name}Request ToRequest() => new(`,
    toRequest.map((x, i) => `        ${x}${i < toRequest.length - 1 ? "," : ");"}`),
    "",
    `    public static ${e.name}Form From(${e.name}Response item) => new()`,
    "    {",
    fromResponse.map((x) => `        ${x},`),
    "    };",
    "}",
    "",
  );
}

/** The HTML of one field in the form. */
function fieldMarkup(f: ResolvedField): string {
  const name = `Input.${f.name}`;
  const label = `        <label asp-for="${name}">${f.label}</label>`;
  const required = f.required ? " required" : "";
  const max = f.maxLength && f.csType === "string" && !f.enum ? ` maxlength="${f.maxLength}"` : "";
  const error = `        <span asp-validation-for="${name}" class="error"></span>`;
  if (f.kind === "yesNo") {
    return lines('    <div class="field check">', `        <input asp-for="${name}" type="checkbox" />`, label, error, "    </div>");
  }
  let input: string;
  switch (f.kind) {
    case "longText": input = `        <textarea asp-for="${name}"${max}${required}></textarea>`; break;
    case "choice":
      input = lines(
        `        <select asp-for="${name}"${required}>`,
        f.required ? null : '            <option value="">(none)</option>',
        f.enum!.members.map((m) => `            <option value="${m.name}">${m.label}</option>`),
        "        </select>",
      );
      break;
    case "email": input = `        <input asp-for="${name}" type="email"${max}${required} />`; break;
    case "phone": input = `        <input asp-for="${name}" type="tel"${max}${required} />`; break;
    case "url": input = `        <input asp-for="${name}" type="url"${max}${required} />`; break;
    case "money": input = `        <input asp-for="${name}" type="number" step="0.01"${f.min !== undefined ? ` min="${f.min}"` : ""}${required} />`; break;
    case "decimal": input = `        <input asp-for="${name}" type="number" step="any"${required} />`; break;
    case "number": input = `        <input asp-for="${name}" type="number" step="1"${required} />`; break;
    case "date": input = `        <input asp-for="${name}" type="date"${required} />`; break;
    case "dateTime": input = `        <input asp-for="${name}" type="datetime-local"${required} />`; break;
    case "tags": input = `        <input asp-for="${name}" placeholder="Separated by commas" />`; break;
    default: input = `        <input asp-for="${name}"${max}${required} />`;
  }
  return lines('    <div class="field">', label, input, error, "    </div>");
}

function pickerMarkup(p: ForgeProject, e: ResolvedEntity): string[] {
  return pickers(p, e).map(({ relation: r, target }) => lines(
    '    <div class="field">',
    `        <label asp-for="Input.${r.foreignKey}">${label(target.name)}</label>`,
    `        <select asp-for="Input.${r.foreignKey}" asp-items="Model.${r.name}Options"${r.required ? " required" : ""}>`,
    `            <option value="">(${r.required ? "choose" : "none"})</option>`,
    "        </select>",
    `        <span asp-validation-for="Input.${r.foreignKey}" class="error"></span>`,
    "    </div>",
  ));
}

/** Loads the rows a drop-down offers (the first 100). */
function pickerLoading(p: ForgeProject, e: ResolvedEntity): { props: string[]; load: string[] } {
  const list = pickers(p, e);
  const props = list.map(({ relation: r }) => `    public IReadOnlyList<SelectListItem> ${r.name}Options { get; private set; } = [];`);
  const load = list.map(({ relation: r, target }) => {
    const shown = displayField(target);
    return lines(
      `        var ${camel(r.name)} = await api.GetAsync<PagedResult<${target.name}Response>>(${str(`${target.route}?pageSize=100`)}, cancellationToken);`,
      `        ${r.name}Options = ${camel(r.name)}.Value?.Items`,
      `            .Select(x => new SelectListItem(${shown ? `x.${shown.name}${shown.nullable ? " ?? x.Id.ToString()" : ""}` : "x.Id.ToString()"}, x.Id.ToString()))`,
      "            .ToList() ?? [];",
    );
  });
  return { props, load };
}

function cellMarkup(f: ResolvedField): string {
  if (f.kind === "yesNo") return `<td>@(item.${f.name} ? "Yes" : "No")</td>`;
  if (f.kind === "money") return `<td>@item.${f.name}${f.nullable ? "?" : ""}.ToString("0.00")</td>`;
  if (f.kind === "dateTime") return `<td>@item.${f.name}${f.nullable ? "?" : ""}.ToString("yyyy-MM-dd HH:mm")</td>`;
  if (f.kind === "date") return `<td>@item.${f.name}${f.nullable ? "?" : ""}.ToString("yyyy-MM-dd")</td>`;
  return `<td>@item.${f.name}</td>`;
}

function entityPages(p: ForgeProject, e: ResolvedEntity): GeneratedFile[] {
  const W = webNs(p);
  const dir = `${webDir(p)}/Pages/${e.plural}`;
  const ns = `${W}.Pages.${e.plural}`;
  const access = `AppAccess.${e.plural}`;
  const route = e.route;
  const cols = columns(e);
  const shown = displayField(e);
  const title = (item: string) => shown ? `@(${item}?.${shown.name} ?? "")` : "@Model.Id";
  const { props: pickerProps, load: pickerLoad } = pickerLoading(p, e);
  const hasPickers = pickerProps.length > 0;
  const form = [...requestFields(e).map(fieldMarkup), ...pickerMarkup(p, e)];
  const usings = (extra: string[] = []) => lines(
    `using ${W}.Api;`,
    `using ${W}.Models;`,
    "",
    "using Microsoft.AspNetCore.Authorization;",
    "using Microsoft.AspNetCore.Mvc;",
    ...extra,
  );
  const loadOptions = hasPickers ? lines(
    "",
    "    private async Task LoadOptionsAsync(CancellationToken cancellationToken)",
    "    {",
    pickerLoad.join("\n\n"),
    "    }",
  ) : null;
  const selectUsing = hasPickers ? ["using Microsoft.AspNetCore.Mvc.Rendering;"] : [];

  const files: GeneratedFile[] = [];

  // ---- the list
  files.push({
    path: `${dir}/Index.cshtml.cs`,
    content: lines(
      usings(),
      "",
      `namespace ${ns};`,
      "",
      `/// <summary>Generated by Kipora Forge: the list of ${camel(e.plural)}, with search and pages.</summary>`,
      `[Authorize(Roles = ${access}.Read)]`,
      "public sealed class IndexModel(ApiClient api) : ApiPageModel",
      "{",
      "    private const int PageSize = 20;",
      "",
      "    [BindProperty(SupportsGet = true)]",
      "    public string? Search { get; set; }",
      "",
      '    [BindProperty(SupportsGet = true, Name = "page")]',
      "    public int PageNumber { get; set; } = 1;",
      "",
      `    public PagedResult<${e.name}Response> Result { get; private set; } = new([], 1, PageSize, 0);`,
      "",
      "    public async Task<IActionResult> OnGetAsync(CancellationToken cancellationToken)",
      "    {",
      `        var path = $"${route}?page={Math.Max(PageNumber, 1)}&pageSize={PageSize}";`,
      "        if (!string.IsNullOrWhiteSpace(Search))",
      "        {",
      '            path += "&search=" + Uri.EscapeDataString(Search);',
      "        }",
      "",
      `        var result = await api.GetAsync<PagedResult<${e.name}Response>>(path, cancellationToken);`,
      "        if (!result.IsSuccess || result.Value is null)",
      "        {",
      "            return await FailedAsync(result);",
      "        }",
      "",
      "        Result = result.Value;",
      "        return Page();",
      "    }",
      "}",
      "",
    ),
  });
  files.push({
    path: `${dir}/Index.cshtml`,
    content: lines(
      "@page",
      "@model IndexModel",
      `@{ ViewData["Title"] = ${str(label(e.plural))}; }`,
      "",
      `<h1>${label(e.plural)}</h1>`,
      "",
      '<div class="bar">',
      '    <form method="get">',
      '        <input asp-for="Search" placeholder="Search..." />',
      '        <button type="submit" class="secondary">Search</button>',
      "    </form>",
      `    @if (AppAccess.Can(User, ${access}.Write)) { <a class="button" asp-page="Create">New ${lower(e.name)}</a> }`,
      "</div>",
      "",
      "@if (Model.Problem is not null) { <p class=\"problem\">@Model.Problem</p> }",
      "",
      "<table>",
      "    <thead>",
      "        <tr>",
      cols.map((f) => `            <th>${f.label}</th>`),
      "            <th></th>",
      "        </tr>",
      "    </thead>",
      "    <tbody>",
      "        @foreach (var item in Model.Result.Items)",
      "        {",
      "            <tr>",
      cols.map((f) => `                ${cellMarkup(f)}`),
      '                <td><a asp-page="Edit" asp-route-id="@item.Id">Open</a></td>',
      "            </tr>",
      "        }",
      "    </tbody>",
      "</table>",
      "",
      "@if (Model.Result.TotalCount == 0) { <p class=\"muted\">Nothing here yet.</p> }",
      "",
      '<div class="pager">',
      '    @if (Model.Result.HasPrevious) { <a asp-route-page="@(Model.Result.Page - 1)" asp-route-search="@Model.Search">Previous</a> }',
      '    <span class="muted">Page @Model.Result.Page of @Math.Max(Model.Result.TotalPages, 1) · @Model.Result.TotalCount in total</span>',
      '    @if (Model.Result.HasNext) { <a asp-route-page="@(Model.Result.Page + 1)" asp-route-search="@Model.Search">Next</a> }',
      "</div>",
      "",
    ),
  });

  // ---- new
  files.push({
    path: `${dir}/Create.cshtml.cs`,
    content: lines(
      usings(selectUsing),
      "",
      `namespace ${ns};`,
      "",
      `/// <summary>Generated by Kipora Forge: a new ${camel(e.name)}.</summary>`,
      `[Authorize(Roles = ${access}.Write)]`,
      "public sealed class CreateModel(ApiClient api) : ApiPageModel",
      "{",
      "    [BindProperty]",
      `    public ${e.name}Form Input { get; set; } = new();`,
      pickerProps.length ? "\n" + pickerProps.join("\n\n") : null,
      "",
      hasPickers
        ? "    public async Task OnGetAsync(CancellationToken cancellationToken) => await LoadOptionsAsync(cancellationToken);"
        : "    public void OnGet()\n    {\n    }",
      "",
      "    public async Task<IActionResult> OnPostAsync(CancellationToken cancellationToken)",
      "    {",
      `        var result = await api.PostAsync<${e.name}Response>(${str(route)}, Input.ToRequest(), cancellationToken);`,
      "        if (!result.IsSuccess || result.Value is null)",
      "        {",
      hasPickers ? "            await LoadOptionsAsync(cancellationToken);" : null,
      "            return await FailedAsync(result);",
      "        }",
      "",
      '        return RedirectToPage("Edit", new { id = result.Value.Id });',
      "    }",
      loadOptions,
      "}",
      "",
    ),
  });
  files.push({
    path: `${dir}/Create.cshtml`,
    content: lines(
      "@page",
      "@model CreateModel",
      `@{ ViewData["Title"] = ${str(`New ${lower(e.name)}`)}; }`,
      "",
      `<h1>New ${lower(e.name)}</h1>`,
      "",
      "@if (Model.Problem is not null) { <p class=\"problem\">@Model.Problem</p> }",
      "",
      '<form method="post">',
      form,
      '    <div class="bar">',
      '        <button type="submit">Save</button>',
      '        <a class="button secondary" asp-page="Index">Cancel</a>',
      "    </div>",
      "</form>",
      "",
    ),
  });

  // ---- open / change
  const personal = e.personalData;
  files.push({
    path: `${dir}/Edit.cshtml.cs`,
    content: lines(
      usings(selectUsing),
      "",
      `namespace ${ns};`,
      "",
      `/// <summary>Generated by Kipora Forge: one ${camel(e.name)}, to read or change.</summary>`,
      `[Authorize(Roles = ${access}.Read)]`,
      "public sealed class EditModel(ApiClient api) : ApiPageModel",
      "{",
      "    [BindProperty(SupportsGet = true)]",
      "    public Guid Id { get; set; }",
      "",
      "    [BindProperty]",
      `    public ${e.name}Form Input { get; set; } = new();`,
      "",
      `    public ${e.name}Response? Item { get; private set; }`,
      pickerProps.length ? "\n" + pickerProps.join("\n\n") : null,
      "",
      "    public async Task<IActionResult> OnGetAsync(CancellationToken cancellationToken)",
      "    {",
      `        var result = await api.GetAsync<${e.name}Response>($"${route}/{Id}", cancellationToken);`,
      "        if (!result.IsSuccess || result.Value is null)",
      "        {",
      "            return await FailedAsync(result);",
      "        }",
      "",
      "        Item = result.Value;",
      `        Input = ${e.name}Form.From(result.Value);`,
      hasPickers ? "        await LoadOptionsAsync(cancellationToken);" : null,
      "        return Page();",
      "    }",
      "",
      "    public async Task<IActionResult> OnPostAsync(CancellationToken cancellationToken)",
      "    {",
      `        // Seeing it is not enough to change it: the same check as the API.`,
      `        if (!AppAccess.Can(User, ${access}.Write))`,
      "        {",
      "            return Forbid();",
      "        }",
      "",
      `        var result = await api.PutAsync<${e.name}Response>($"${route}/{Id}", Input.ToRequest(), cancellationToken);`,
      "        if (!result.IsSuccess || result.Value is null)",
      "        {",
      hasPickers ? "            await LoadOptionsAsync(cancellationToken);" : null,
      "            return await FailedAsync(result);",
      "        }",
      "",
      '        return RedirectToPage("Index");',
      "    }",
      personal ? lines(
        "",
        "    /// <summary>Everything stored about this person, as a file (GDPR right of access). The API writes it in its audit log.</summary>",
        "    public async Task<IActionResult> OnGetExportAsync(CancellationToken cancellationToken)",
        "    {",
        `        if (!AppAccess.Can(User, ${access}.Delete))`,
        "        {",
        "            return Forbid();",
        "        }",
        "",
        `        var result = await api.GetTextAsync($"${route}/{Id}/personal-data", cancellationToken);`,
        "        if (!result.IsSuccess || result.Value is null)",
        "        {",
        "            return await FailedAsync(result);",
        "        }",
        "",
        `        return File(System.Text.Encoding.UTF8.GetBytes(result.Value), "application/json", $"${camel(e.name)}-{Id}.json");`,
        "    }",
      ) : null,
      loadOptions,
      "}",
      "",
    ),
  });
  files.push({
    path: `${dir}/Edit.cshtml`,
    content: lines(
      "@page \"{id:guid}\"",
      "@model EditModel",
      `@{`,
      `    ViewData["Title"] = ${str(label(e.name))};`,
      `    var canWrite = AppAccess.Can(User, ${access}.Write);`,
      `    var canDelete = AppAccess.Can(User, ${access}.Delete);`,
      "}",
      "",
      `<h1>${label(e.name)}</h1>`,
      personal ? '@if (Model.Item?.AnonymizedAt is not null) { <p class="muted">Anonymized @Model.Item.AnonymizedAt.Value.ToString("yyyy-MM-dd"): the personal data is gone and cannot be written back.</p> }' : null,
      "",
      "@if (Model.Problem is not null) { <p class=\"problem\">@Model.Problem</p> }",
      "",
      '<form method="post">',
      "    <fieldset disabled=\"@(!canWrite)\">",
      form.map((x) => x.replace(/^/gm, "    ")),
      "    </fieldset>",
      '    <div class="bar">',
      "        @if (canWrite) { <button type=\"submit\">Save</button> }",
      '        <a class="button secondary" asp-page="Index">Back</a>',
      "        @if (canDelete) { <a class=\"button secondary\" asp-page=\"Delete\" asp-route-id=\"@Model.Id\">Delete</a> }",
      "    </div>",
      "</form>",
      personal ? lines(
        "",
        "@if (canDelete)",
        "{",
        "    <h2>Personal data</h2>",
        '    <p class="muted">The person has the right to get everything stored about them, and to have it erased.</p>',
        '    <div class="bar">',
        '        <a class="button secondary" asp-page-handler="Export" asp-route-id="@Model.Id">Export as a file</a>',
        '        <a class="button secondary" asp-page="Anonymize" asp-route-id="@Model.Id">Anonymize</a>',
        "    </div>",
        "}",
      ) : null,
      "",
    ),
  });

  // ---- delete, after a confirmation
  const confirmPage = (kind: "Delete" | "Anonymize") => {
    const anonymize = kind === "Anonymize";
    const action = anonymize ? `$"${route}/{Id}/personal-data"` : `$"${route}/{Id}"`;
    return [
      {
        path: `${dir}/${kind}.cshtml.cs`,
        content: lines(
          usings(),
          "",
          `namespace ${ns};`,
          "",
          anonymize
            ? `/// <summary>Generated by Kipora Forge: erases the personal data of one ${camel(e.name)} for good (GDPR), after a confirmation.</summary>`
            : `/// <summary>Generated by Kipora Forge: deletes one ${camel(e.name)}, after a confirmation.</summary>`,
          `[Authorize(Roles = ${access}.Delete)]`,
          `public sealed class ${kind}Model(ApiClient api) : ApiPageModel`,
          "{",
          "    [BindProperty(SupportsGet = true)]",
          "    public Guid Id { get; set; }",
          "",
          `    public ${e.name}Response? Item { get; private set; }`,
          "",
          "    public async Task<IActionResult> OnGetAsync(CancellationToken cancellationToken)",
          "    {",
          `        var result = await api.GetAsync<${e.name}Response>($"${route}/{Id}", cancellationToken);`,
          "        if (!result.IsSuccess || result.Value is null)",
          "        {",
          "            return await FailedAsync(result);",
          "        }",
          "",
          "        Item = result.Value;",
          "        return Page();",
          "    }",
          "",
          "    public async Task<IActionResult> OnPostAsync(CancellationToken cancellationToken)",
          "    {",
          `        var result = await api.DeleteAsync(${action}, cancellationToken);`,
          "        if (!result.IsSuccess)",
          "        {",
          "            return await FailedAsync(result);",
          "        }",
          "",
          anonymize ? '        return RedirectToPage("Edit", new { id = Id });' : '        return RedirectToPage("Index");',
          "    }",
          "}",
          "",
        ),
      },
      {
        path: `${dir}/${kind}.cshtml`,
        content: lines(
          "@page \"{id:guid}\"",
          `@model ${kind}Model`,
          `@{ ViewData["Title"] = ${str(anonymize ? "Anonymize" : `Delete ${lower(e.name)}`)}; }`,
          "",
          anonymize ? `<h1>Anonymize this ${lower(e.name)}?</h1>` : `<h1>Delete this ${lower(e.name)}?</h1>`,
          "",
          "@if (Model.Problem is not null) { <p class=\"problem\">@Model.Problem</p> }",
          "",
          `<p><strong>${title("Model.Item")}</strong></p>`,
          anonymize
            ? "<p>Its personal data is overwritten for good. The record stays, so what points at it still adds up. This cannot be undone.</p>"
            : "<p>It disappears from every list.</p>",
          "",
          '<form method="post">',
          '    <div class="bar">',
          `        <button type="submit" class="danger">${anonymize ? "Anonymize" : "Delete"}</button>`,
          '        <a class="button secondary" asp-page="Edit" asp-route-id="@Model.Id">Cancel</a>',
          "    </div>",
          "</form>",
          "",
        ),
      },
    ];
  };
  files.push(...confirmPage("Delete"));
  if (personal) files.push(...confirmPage("Anonymize"));
  return files;
}

// ---------------------------------------------------------------- the people who sign in

/** Administrators list people, add them with a role, change their role and deactivate them. */
function userPages(p: ForgeProject): GeneratedFile[] {
  const W = webNs(p);
  const dir = `${webDir(p)}/Pages/Users`;
  const ns = `${W}.Pages.Users`;
  const route = USERS_ROUTE;
  const roleOptions = lines(
    "                        @foreach (var role in AppAccess.Users.Roles)",
    "                        {",
    "                            if (item.Roles.Contains(role)) { <option value=\"@role\" selected>@role</option> }",
    "                            else { <option value=\"@role\">@role</option> }",
    "                        }",
  );
  const field = (name: string, text: string, input: string) => lines(
    '    <div class="field">',
    `        <label asp-for="Input.${name}">${text}</label>`,
    `        ${input}`,
    "    </div>",
  );

  return [
    {
      path: `${webDir(p)}/Models/UserModels.cs`,
      content: lines(
        `namespace ${W}.Models;`,
        "",
        "/// <summary>A person of the workspace, as the API sends it.</summary>",
        "public sealed record UserAccountResponse(",
        "    Guid Id,",
        "    string Email,",
        "    string FirstName,",
        "    string LastName,",
        "    string FullName,",
        "    IReadOnlyCollection<string> Roles,",
        "    bool IsActive,",
        "    bool EmailConfirmed,",
        "    DateTimeOffset? LastLoginAt,",
        "    DateTimeOffset CreatedAt);",
        "",
        "/// <summary>What the API expects to add a person.</summary>",
        "public sealed record CreateUserRequest(string Email, string FirstName, string LastName, string Role, string Password);",
        "",
        "/// <summary>What the API expects to change a person's role.</summary>",
        "public sealed record ChangeUserRoleRequest(string Role);",
        "",
        "/// <summary>The form to add a person. Empty fields are allowed while typing: the API says what is missing.</summary>",
        "public sealed class UserForm",
        "{",
        "    public string? Email { get; set; }",
        "",
        "    public string? FirstName { get; set; }",
        "",
        "    public string? LastName { get; set; }",
        "",
        `    public string? Role { get; set; } = ${str(defaultRole(p))};`,
        "",
        "    public string? Password { get; set; }",
        "",
        "    public CreateUserRequest ToRequest() => new(",
        "        Email ?? string.Empty,",
        "        FirstName ?? string.Empty,",
        "        LastName ?? string.Empty,",
        "        Role ?? string.Empty,",
        "        Password ?? string.Empty);",
        "}",
        "",
      ),
    },
    {
      path: `${dir}/Index.cshtml.cs`,
      content: lines(
        "using System.Security.Claims;",
        "",
        `using ${W}.Api;`,
        `using ${W}.Models;`,
        "",
        "using Microsoft.AspNetCore.Authorization;",
        "using Microsoft.AspNetCore.Mvc;",
        "using Microsoft.AspNetCore.Mvc.RazorPages;",
        "",
        `namespace ${ns};`,
        "",
        "/// <summary>Generated by Kipora Forge: the people who sign in, their roles, and who may still sign in.</summary>",
        "[Authorize(Roles = AppAccess.Users.Manage)]",
        "public sealed class IndexModel(ApiClient api) : ApiPageModel",
        "{",
        "    private const int PageSize = 20;",
        "",
        "    [BindProperty(SupportsGet = true)]",
        "    public string? Search { get; set; }",
        "",
        '    [BindProperty(SupportsGet = true, Name = "page")]',
        "    public int PageNumber { get; set; } = 1;",
        "",
        "    public PagedResult<UserAccountResponse> Result { get; private set; } = new([], 1, PageSize, 0);",
        "",
        "    /// <summary>The administrator looking at the page: the API does not let them change their own row.</summary>",
        "    public Guid? CurrentUserId =>",
        "        Guid.TryParse(User.FindFirstValue(ClaimTypes.NameIdentifier), out var id) ? id : null;",
        "",
        "    public async Task<IActionResult> OnGetAsync(CancellationToken cancellationToken) =>",
        "        await LoadAsync(cancellationToken) ?? Page();",
        "",
        "    public async Task<IActionResult> OnPostRoleAsync(Guid id, string role, CancellationToken cancellationToken) =>",
        "        await AfterAsync(",
        `            await api.PutAsync<UserAccountResponse>($"${route}/{id}/role", new ChangeUserRoleRequest(role), cancellationToken),`,
        "            cancellationToken);",
        "",
        "    public async Task<IActionResult> OnPostDeactivateAsync(Guid id, CancellationToken cancellationToken) =>",
        `        await AfterAsync(await api.DeleteAsync($"${route}/{id}", cancellationToken), cancellationToken);`,
        "",
        "    public async Task<IActionResult> OnPostReactivateAsync(Guid id, CancellationToken cancellationToken) =>",
        `        await AfterAsync(await api.PostAsync($"${route}/{id}/reactivate", cancellationToken), cancellationToken);`,
        "",
        "    /// <summary>Done: the list again. Refused for a reason the person can read (their own row): the list, with the reason.</summary>",
        "    private async Task<IActionResult> AfterAsync<T>(ApiResult<T> result, CancellationToken cancellationToken)",
        "    {",
        "        if (result.IsSuccess)",
        "        {",
        "            return RedirectToPage(new { search = Search });",
        "        }",
        "",
        "        var failed = await FailedAsync(result);",
        "        return failed is PageResult ? await LoadAsync(cancellationToken) ?? Page() : failed;",
        "    }",
        "",
        "    private async Task<IActionResult?> LoadAsync(CancellationToken cancellationToken)",
        "    {",
        `        var path = $"${route}?page={Math.Max(PageNumber, 1)}&pageSize={PageSize}";`,
        "        if (!string.IsNullOrWhiteSpace(Search))",
        "        {",
        '            path += "&search=" + Uri.EscapeDataString(Search);',
        "        }",
        "",
        "        var result = await api.GetAsync<PagedResult<UserAccountResponse>>(path, cancellationToken);",
        "        if (!result.IsSuccess || result.Value is null)",
        "        {",
        "            return await FailedAsync(result);",
        "        }",
        "",
        "        Result = result.Value;",
        "        return null;",
        "    }",
        "}",
        "",
      ),
    },
    {
      path: `${dir}/Index.cshtml`,
      content: lines(
        "@page",
        "@model IndexModel",
        '@{ ViewData["Title"] = "Users"; }',
        "",
        "<h1>Users</h1>",
        "",
        '<div class="bar">',
        '    <form method="get">',
        '        <input asp-for="Search" placeholder="Name or email..." />',
        '        <button type="submit" class="secondary">Search</button>',
        "    </form>",
        '    <a class="button" asp-page="Create">New user</a>',
        "</div>",
        "",
        "@if (Model.Problem is not null) { <p class=\"problem\">@Model.Problem</p> }",
        "",
        "<table>",
        "    <thead>",
        "        <tr>",
        "            <th>Name</th>",
        "            <th>Email</th>",
        "            <th>Role</th>",
        "            <th>Status</th>",
        "            <th>Last sign-in</th>",
        "            <th></th>",
        "        </tr>",
        "    </thead>",
        "    <tbody>",
        "        @foreach (var item in Model.Result.Items)",
        "        {",
        "            var isMe = item.Id == Model.CurrentUserId;",
        "            <tr>",
        '                <td>@item.FullName @if (isMe) { <span class="muted">(you)</span> }</td>',
        "                <td>@item.Email</td>",
        "                <td>",
        "                    @if (isMe)",
        "                    {",
        '                        @(string.Join(", ", item.Roles))',
        "                    }",
        "                    else",
        "                    {",
        '                        <form method="post" asp-page-handler="Role" asp-route-id="@item.Id" asp-route-search="@Model.Search" class="inline">',
        '                            <select name="role" aria-label="Role">',
        roleOptions.replace(/^/gm, "    "),
        "                            </select>",
        '                            <button type="submit" class="secondary">Change</button>',
        "                        </form>",
        "                    }",
        "                </td>",
        '                <td>@(item.IsActive ? "Active" : "Deactivated")</td>',
        '                <td>@(item.LastLoginAt?.ToString("yyyy-MM-dd HH:mm") ?? "Never")</td>',
        "                <td>",
        "                    @if (!isMe && item.IsActive)",
        "                    {",
        '                        <form method="post" asp-page-handler="Deactivate" asp-route-id="@item.Id" asp-route-search="@Model.Search" class="inline">',
        '                            <button type="submit" class="danger">Deactivate</button>',
        "                        </form>",
        "                    }",
        "                    else if (!isMe)",
        "                    {",
        '                        <form method="post" asp-page-handler="Reactivate" asp-route-id="@item.Id" asp-route-search="@Model.Search" class="inline">',
        '                            <button type="submit" class="secondary">Reactivate</button>',
        "                        </form>",
        "                    }",
        "                </td>",
        "            </tr>",
        "        }",
        "    </tbody>",
        "</table>",
        "",
        '<p class="muted">A new role or a deactivation ends the person\'s sessions at once: they sign in again with what they may do now. Nothing is deleted.</p>',
        "",
        '<div class="pager">',
        '    @if (Model.Result.HasPrevious) { <a asp-route-page="@(Model.Result.Page - 1)" asp-route-search="@Model.Search">Previous</a> }',
        '    <span class="muted">Page @Model.Result.Page of @Math.Max(Model.Result.TotalPages, 1) · @Model.Result.TotalCount in total</span>',
        '    @if (Model.Result.HasNext) { <a asp-route-page="@(Model.Result.Page + 1)" asp-route-search="@Model.Search">Next</a> }',
        "</div>",
        "",
      ),
    },
    {
      path: `${dir}/Create.cshtml.cs`,
      content: lines(
        `using ${W}.Api;`,
        `using ${W}.Models;`,
        "",
        "using Microsoft.AspNetCore.Authorization;",
        "using Microsoft.AspNetCore.Mvc;",
        "",
        `namespace ${ns};`,
        "",
        "/// <summary>Generated by Kipora Forge: adds a person with one role.</summary>",
        "[Authorize(Roles = AppAccess.Users.Manage)]",
        "public sealed class CreateModel(ApiClient api) : ApiPageModel",
        "{",
        "    [BindProperty]",
        "    public UserForm Input { get; set; } = new();",
        "",
        "    public void OnGet()",
        "    {",
        "    }",
        "",
        "    public async Task<IActionResult> OnPostAsync(CancellationToken cancellationToken)",
        "    {",
        `        var result = await api.PostAsync<UserAccountResponse>(${str(route)}, Input.ToRequest(), cancellationToken);`,
        "        if (!result.IsSuccess || result.Value is null)",
        "        {",
        "            return await FailedAsync(result);",
        "        }",
        "",
        '        return RedirectToPage("Index");',
        "    }",
        "}",
        "",
      ),
    },
    {
      path: `${dir}/Create.cshtml`,
      content: lines(
        "@page",
        "@model CreateModel",
        '@{ ViewData["Title"] = "New user"; }',
        "",
        "<h1>New user</h1>",
        '<p class="muted">They can sign in at once with this email and password. This site sends no emails: tell them the password yourself.</p>',
        "",
        "@if (Model.Problem is not null) { <p class=\"problem\">@Model.Problem</p> }",
        "",
        '<form method="post">',
        "    <!-- Every reason the API gave, the password rules included. -->",
        '    <div asp-validation-summary="All" class="error"></div>',
        field("Email", "Email", '<input asp-for="Input.Email" type="email" maxlength="256" autocomplete="off" required />'),
        field("FirstName", "First name", '<input asp-for="Input.FirstName" maxlength="100" required />'),
        field("LastName", "Last name", '<input asp-for="Input.LastName" maxlength="150" required />'),
        lines(
          '    <div class="field">',
          '        <label asp-for="Input.Role">Role</label>',
          '        <select asp-for="Input.Role" required>',
          "            @foreach (var role in AppAccess.Users.Roles) { <option value=\"@role\">@role</option> }",
          "        </select>",
          "    </div>",
        ),
        field("Password", "Password", '<input asp-for="Input.Password" type="password" minlength="10" maxlength="128" autocomplete="new-password" required />'),
        '    <p class="muted">At least 10 characters, with a capital letter, a small letter and a digit.</p>',
        '    <div class="bar">',
        '        <button type="submit">Add</button>',
        '        <a class="button secondary" asp-page="Index">Cancel</a>',
        "    </div>",
        "</form>",
        "",
      ),
    },
  ];
}

// ---------------------------------------------------------------- everything

export function webFiles(p: ForgeProject): GeneratedFile[] {
  if (p.frontend !== "razorPages") return [];
  const dir = webDir(p);
  const out: GeneratedFile[] = [
    { path: `${dir}/${p.project}.Web.csproj`, content: csprojFile(p) },
    { path: `${dir}/Program.cs`, content: programFile(p) },
    { path: `${dir}/appsettings.json`, content: appSettingsFile() },
    { path: `${dir}/Properties/launchSettings.json`, content: launchSettingsFile() },
    { path: `${dir}/Api/ApiClient.cs`, content: apiClientFile(p) },
    { path: `${dir}/Api/ApiResult.cs`, content: apiResultFile(p) },
    { path: `${dir}/Api/AccessTokenHandler.cs`, content: accessTokenHandlerFile(p) },
    { path: `${dir}/Api/ClientAddressHandler.cs`, content: clientAddressHandlerFile(p) },
    { path: `${dir}/Auth/AuthClient.cs`, content: authClientFile(p) },
    { path: `${dir}/Auth/SessionEvents.cs`, content: sessionFile(p) },
    { path: `${dir}/AppAccess.cs`, content: accessFile(p) },
    { path: `${dir}/Models/PagedResult.cs`, content: pagedResultFile(p) },
    { path: `${dir}/wwwroot/css/site.css`, content: siteCss() },
    ...homePages(p),
    ...userPages(p),
  ];
  for (const e of p.entities) {
    out.push({ path: `${dir}/Models/${e.name}Models.cs`, content: modelsFile(p, e) });
    out.push(...entityPages(p, e));
  }
  return out;
}

function pagedResultFile(p: ForgeProject): string {
  return lines(
    `namespace ${webNs(p)}.Models;`,
    "",
    "/// <summary>One page of a list, as the API sends it.</summary>",
    "public sealed record PagedResult<T>(IReadOnlyList<T> Items, int Page, int PageSize, int TotalCount)",
    "{",
    "    public int TotalPages => PageSize == 0 ? 0 : (int)Math.Ceiling(TotalCount / (double)PageSize);",
    "",
    "    public bool HasPrevious => Page > 1;",
    "",
    "    public bool HasNext => Page < TotalPages;",
    "}",
    "",
  );
}

/** The solution: the API, the tests and (with a frontend) the site. */
export function solutionFile(p: ForgeProject): string {
  return lines(
    "<Solution>",
    '  <Folder Name="/src/">',
    `    <Project Path="src/${p.project}.Api/${p.project}.Api.csproj" />`,
    p.frontend === "razorPages" ? `    <Project Path="src/${p.project}.Web/${p.project}.Web.csproj" />` : null,
    "  </Folder>",
    '  <Folder Name="/tests/">',
    `    <Project Path="tests/${p.project}.IntegrationTests/${p.project}.IntegrationTests.csproj" />`,
    "  </Folder>",
    "</Solution>",
    "",
  );
}

/** Visual Studio: one launch profile that starts the API and the site together (F5). */
export function solutionLaunchFile(p: ForgeProject): string {
  return JSON.stringify([
    {
      Name: "API + Web",
      Projects: [
        { Path: `src\\${p.project}.Api\\${p.project}.Api.csproj`, Action: "Start" },
        { Path: `src\\${p.project}.Web\\${p.project}.Web.csproj`, Action: "Start" },
      ],
    },
  ], null, 2) + "\n";
}
