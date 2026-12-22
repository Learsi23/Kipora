using System.Net;
using System.Security.Claims;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Xunit;

namespace Kipora.Guard.Tests;

/// <summary>A fake Kipora: checks every signature like the real one, and remembers the events.</summary>
sealed class FakeKipora : HttpMessageHandler
{
    public const string Source = "src_0123456789abcdef";
    public const string Secret = "kgs_test_secret";
    public List<JsonElement> Events { get; } = [];
    public List<string> Actions { get; } = [];
    public string Blocks { get; set; } = """{"blocks":[{"kind":"ip","value":"203.0.113.66","until":null}]}""";

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
    {
        var action = request.RequestUri!.Segments.Last();
        var body = request.Content is null ? "" : await request.Content.ReadAsStringAsync(ct);
        var ts = long.Parse(request.Headers.GetValues("X-Kipora-Timestamp").Single());
        var nonce = request.Headers.GetValues("X-Kipora-Nonce").Single();
        Assert.Equal(Source, request.Headers.GetValues("X-Kipora-Source").Single());
        Assert.Matches("^[a-f0-9]{32}$", nonce);
        Assert.Equal(GuardClient.Sign(Secret, ts, nonce, action, body), request.Headers.GetValues("X-Kipora-Signature").Single());
        Actions.Add(action);
        var json = action switch
        {
            "blocks" => Blocks,
            "alerts" => """{"style":{"icon":"robot","minSeverity":"high"},"incidents":[{"id":"inc_0123456789abcdef","title":"Password guessing from one address","severity":"high"}]}""",
            "events" => """{"received":1,"stored":1,"incidents":[]}""",
            _ => """{"error":"not_found"}""",
        };
        if (action == "events") foreach (var e in JsonDocument.Parse(body).RootElement.GetProperty("events").EnumerateArray()) Events.Add(e.Clone());
        return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(json, Encoding.UTF8, "application/json") };
    }
}

/// <summary>Signs a test user in from two headers: X-Test-User and X-Test-Role.</summary>
sealed class TestAuth(IOptionsMonitor<AuthenticationSchemeOptions> o, ILoggerFactory l, UrlEncoder e) : AuthenticationHandler<AuthenticationSchemeOptions>(o, l, e)
{
    protected override Task<AuthenticateResult> HandleAuthenticateAsync()
    {
        if (!Request.Headers.TryGetValue("X-Test-User", out var user)) return Task.FromResult(AuthenticateResult.NoResult());
        var claims = new List<Claim> { new(ClaimTypes.Name, user!) };
        if (Request.Headers.TryGetValue("X-Test-Role", out var role)) claims.Add(new(ClaimTypes.Role, role!));
        return Task.FromResult(AuthenticateResult.Success(new AuthenticationTicket(new ClaimsPrincipal(new ClaimsIdentity(claims, "Test")), "Test")));
    }
}

public class GuardTests
{
    [Fact]
    public void The_signature_is_the_same_as_in_Node()
    {
        // The same numbers as @kipora/guard's signGuardRequest: both languages sign alike.
        Assert.Equal("sha256=51e257c1f327a2ef349c67389e25dcdd595f87672f92ba4111a0f01c5619c92f",
            GuardClient.Sign("kgs_test", 1700000000, "abcdefghijklmnop", "events", """{"events":[]}"""));
    }

    static async Task<(IHost Host, HttpClient Http, FakeKipora Kipora, KiporaGuardService Guard)> Start(Dictionary<string, string?>? settings = null)
    {
        var kipora = new FakeKipora();
        var host = await new HostBuilder().ConfigureWebHost(web => web
            .UseTestServer()
            .ConfigureAppConfiguration(c => c.AddInMemoryCollection(settings ?? new()
            {
                ["KiporaGuard:Url"] = "http://kipora.test",
                ["KiporaGuard:Source"] = FakeKipora.Source,
                ["KiporaGuard:Secret"] = FakeKipora.Secret,
            }))
            .ConfigureServices((ctx, s) =>
            {
                s.AddRouting();
                s.AddAuthentication("Test").AddScheme<AuthenticationSchemeOptions, TestAuth>("Test", null);
                s.AddAuthorization();
                s.AddKiporaGuard(ctx.Configuration);
                s.AddHttpClient<GuardClient>().ConfigurePrimaryHttpMessageHandler(() => kipora);
            })
            .Configure(app =>
            {
                // Lets each test choose the caller's address.
                app.Use((ctx, next) =>
                {
                    if (ctx.Request.Headers.TryGetValue("X-Test-Ip", out var ip)) ctx.Connection.RemoteIpAddress = IPAddress.Parse(ip!);
                    return next();
                });
                app.UseKiporaGuard();
                app.UseRouting();
                app.UseAuthentication();
                app.UseAuthorization();
                app.UseEndpoints(e =>
                {
                    e.MapKiporaGuard();
                    e.MapPost("/api/auth/login", (HttpContext c) =>
                    {
                        c.SetGuardUser("anna@shop.test");
                        return Results.Unauthorized();
                    });
                    e.MapGet("/products", () => "ok");
                    // Echoes the body: the app must get it untouched after Guard looked at it.
                    e.MapPost("/api/contact", async (HttpContext c) => { var t = await new StreamReader(c.Request.Body).ReadToEndAsync(); return Results.Text(t); });
                });
            })).StartAsync();
        var guard = host.Services.GetRequiredService<KiporaGuardService>();
        await guard.RefreshBlocksAsync();
        return (host, host.GetTestClient(), kipora, guard);
    }

    static HttpRequestMessage Get(string url, string ip = "198.51.100.10", string? role = null)
    {
        var r = new HttpRequestMessage(HttpMethod.Get, url);
        r.Headers.Add("X-Test-Ip", ip);
        if (role is not null)
        {
            r.Headers.Add("X-Test-User", "boss");
            r.Headers.Add("X-Test-Role", role);
        }
        return r;
    }

    [Fact]
    public async Task A_blocked_address_gets_403_and_others_pass()
    {
        var (host, http, _, guard) = await Start();
        using var _h = host;
        Assert.NotNull(guard.IsBlocked(ip: "203.0.113.66"));
        Assert.Equal(HttpStatusCode.Forbidden, (await http.SendAsync(Get("/products", "203.0.113.66"))).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await http.SendAsync(Get("/products", "203.0.113.67"))).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await http.SendAsync(Get("/products", "::ffff:203.0.113.67"))).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await http.SendAsync(Get("/products", "::ffff:203.0.113.66"))).StatusCode);
    }

    [Fact]
    public async Task Failed_logins_and_scans_are_reported_with_the_account_but_normal_requests_are_not()
    {
        var (host, http, kipora, guard) = await Start();
        using var _h = host;
        var login = new HttpRequestMessage(HttpMethod.Post, "/api/auth/login");
        login.Headers.Add("X-Test-Ip", "198.51.100.20");
        Assert.Equal(HttpStatusCode.Unauthorized, (await http.SendAsync(login)).StatusCode);
        await http.SendAsync(Get("/.env"));
        await http.SendAsync(Get("/products"));
        await http.SendAsync(Get("/products?q=%27%20OR%201=1"));
        await guard.FlushAsync();

        Assert.Equal(3, kipora.Events.Count);
        var first = kipora.Events[0];
        Assert.Equal("token.rejected", first.GetProperty("type").GetString());
        Assert.Equal("anna@shop.test", first.GetProperty("user").GetString());
        Assert.Equal("198.51.100.20", first.GetProperty("ip").GetString());
        Assert.Equal("POST", first.GetProperty("method").GetString());
        Assert.Equal(401, first.GetProperty("status").GetInt32());
        Assert.Equal("/.env", kipora.Events[1].GetProperty("path").GetString());
        Assert.Equal("/products?q=%27%20OR%201=1", kipora.Events[2].GetProperty("path").GetString());
        Assert.DoesNotContain(kipora.Events, e => e.GetProperty("path").GetString() == "/products");
    }

    [Fact]
    public async Task Only_admins_get_the_alerts_and_anyone_gets_the_widget()
    {
        var (host, http, _, _) = await Start();
        using var _h = host;
        Assert.Equal(HttpStatusCode.Unauthorized, (await http.SendAsync(Get("/kipora-guard/alerts"))).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await http.SendAsync(Get("/kipora-guard/alerts", role: "Member"))).StatusCode);
        var ok = await http.SendAsync(Get("/kipora-guard/alerts", role: "Admin"));
        Assert.Equal(HttpStatusCode.OK, ok.StatusCode);
        var data = JsonDocument.Parse(await ok.Content.ReadAsStringAsync()).RootElement;
        Assert.Equal("robot", data.GetProperty("style").GetProperty("icon").GetString());
        Assert.Equal("http://kipora.test/studio#security/{id}", data.GetProperty("link").GetString());
        Assert.Equal("Password guessing from one address", data.GetProperty("incidents")[0].GetProperty("title").GetString());

        var widget = await http.SendAsync(Get("/kipora-guard/widget.js"));
        Assert.Equal("text/javascript", widget.Content.Headers.ContentType!.MediaType);
        Assert.Contains("Kipora Guard widget", await widget.Content.ReadAsStringAsync());
    }

    [Fact]
    public async Task Without_settings_Guard_is_off_and_changes_nothing()
    {
        var (host, http, kipora, guard) = await Start(new());
        using var _h = host;
        Assert.False(guard.Enabled);
        Assert.Equal(HttpStatusCode.OK, (await http.SendAsync(Get("/products", "203.0.113.66"))).StatusCode);
        await http.SendAsync(Get("/.env"));
        await guard.FlushAsync();
        Assert.Empty(kipora.Events);
    }

    static HttpRequestMessage Post(string url, string body, string contentType, string ip = "198.51.100.30")
    {
        var r = new HttpRequestMessage(HttpMethod.Post, url) { Content = new StringContent(body, System.Text.Encoding.UTF8, contentType) };
        r.Headers.Add("X-Test-Ip", ip);
        return r;
    }

    [Fact]
    public async Task Attacks_in_form_and_json_fields_are_reported_never_passwords_and_the_app_gets_the_body_untouched()
    {
        var (host, http, kipora, guard) = await Start();
        using var _h = host;
        var json = """{"name":"Anna","message":"<script>alert(1)</script>","password":"<script>x</script>","items":[{"note":"' OR 1=1 --"}]}""";
        var echo = await http.SendAsync(Post("/api/contact", json, "application/json"));
        Assert.Equal(json, await echo.Content.ReadAsStringAsync());
        await http.SendAsync(Post("/api/contact", "name=Anna&kg_website=http%3A%2F%2Fspam.test", "application/x-www-form-urlencoded"));
        await http.SendAsync(Post("/api/contact", "name=O'Brien&note=Hello", "application/x-www-form-urlencoded"));
        await guard.FlushAsync();

        var inputs = kipora.Events.Where(e => e.GetProperty("type").GetString() == "input.suspicious").ToList();
        Assert.Equal(["message", "items[0].note"], inputs.Select(e => e.GetProperty("field").GetString()));
        Assert.Equal("198.51.100.30", inputs[0].GetProperty("ip").GetString());
        Assert.DoesNotContain(kipora.Events, e => e.TryGetProperty("field", out var f) && f.GetString() == "password");
        Assert.Single(kipora.Events, e => e.GetProperty("type").GetString() == "form.bot");
    }

    [Fact]
    public async Task The_browser_sensor_is_served_and_its_reports_count_with_the_server_s_address_only_when_clean()
    {
        var (host, http, kipora, guard) = await Start();
        using var _h = host;
        Assert.Contains("browser sensor", await (await http.SendAsync(Get("/kipora-guard/sensor.js"))).Content.ReadAsStringAsync());
        Assert.Equal(HttpStatusCode.NoContent, (await http.SendAsync(Post("/kipora-guard/sensor", """{"kind":"too-fast","form":"signup<b>","ms":212.4}""", "application/json", "198.51.100.40"))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await http.SendAsync(Post("/kipora-guard/sensor", """{"kind":"delete-everything"}""", "application/json"))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await http.SendAsync(Post("/kipora-guard/sensor", new string('x', 3000), "application/json"))).StatusCode);
        await guard.FlushAsync();
        var bot = Assert.Single(kipora.Events, e => e.GetProperty("type").GetString() == "form.bot");
        Assert.Equal("198.51.100.40", bot.GetProperty("ip").GetString());
        Assert.Contains("212 ms", bot.GetProperty("detail").GetString());
        Assert.Contains("(form signupb)", bot.GetProperty("detail").GetString());
    }
}
