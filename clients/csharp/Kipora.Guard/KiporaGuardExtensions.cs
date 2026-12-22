using System.Reflection;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace Kipora.Guard;

public static class KiporaGuardExtensions
{
    /// <summary>
    /// Adds Kipora Guard. Settings come from the "KiporaGuard" section, or from KIPORA_GUARD_URL,
    /// KIPORA_GUARD_SOURCE and KIPORA_GUARD_SECRET. Without them Guard stays off.
    /// </summary>
    public static IServiceCollection AddKiporaGuard(this IServiceCollection services, IConfiguration configuration, Action<KiporaGuardOptions>? configure = null)
    {
        services.AddOptions<KiporaGuardOptions>()
            .Bind(configuration.GetSection(KiporaGuardOptions.Section))
            .Configure(o =>
            {
                // Empty values in appsettings.json do not hide the environment variables.
                o.Url = NullIfEmpty(o.Url) ?? NullIfEmpty(configuration["KIPORA_GUARD_URL"]);
                o.Source = NullIfEmpty(o.Source) ?? NullIfEmpty(configuration["KIPORA_GUARD_SOURCE"]);
                o.Secret = NullIfEmpty(o.Secret) ?? NullIfEmpty(configuration["KIPORA_GUARD_SECRET"]);
                configure?.Invoke(o);
            });
        services.AddHttpClient<GuardClient>(c => c.Timeout = TimeSpan.FromSeconds(10));
        services.AddSingleton<KiporaGuardService>();
        services.AddSingleton<IKiporaGuard>(sp => sp.GetRequiredService<KiporaGuardService>());
        services.AddHostedService(sp => sp.GetRequiredService<KiporaGuardService>());
        return services;
    }

    /// <summary>Refuses blocked addresses and reports what matters. Put it early, right after UseForwardedHeaders().</summary>
    public static IApplicationBuilder UseKiporaGuard(this IApplicationBuilder app)
    {
        var o = app.ApplicationServices.GetRequiredService<IOptions<KiporaGuardOptions>>().Value;
        var log = app.ApplicationServices.GetRequiredService<ILoggerFactory>().CreateLogger("Kipora.Guard");
        if (o.Enabled) log.LogInformation("Kipora Guard: on, reporting to {Url}", o.Url);
        else log.LogInformation("Kipora Guard: off (set KiporaGuard:Url, Source and Secret to turn it on)");
        return app.UseMiddleware<KiporaGuardMiddleware>();
    }

    /// <summary>
    /// Serves the alert pop-up for your admin panel: GET {mount}/widget.js (anyone) and GET {mount}/alerts
    /// (only the admin role or policy). Add to your admin pages: &lt;script src="/kipora-guard/widget.js" defer&gt;&lt;/script&gt;
    /// </summary>
    public static IEndpointConventionBuilder MapKiporaGuard(this IEndpointRouteBuilder endpoints)
    {
        var o = endpoints.ServiceProvider.GetRequiredService<IOptions<KiporaGuardOptions>>().Value;
        var mount = "/" + o.MountPath.Trim('/');
        var group = endpoints.MapGroup(mount).ExcludeFromDescription();

        group.MapGet("/widget.js", (HttpContext context) =>
        {
            context.Response.Headers.CacheControl = "public, max-age=3600";
            return Results.Text(Widget.Value, "text/javascript; charset=utf-8");
        }).AllowAnonymous();

        if (o.Sensor)
        {
            // The browser sensor for public pages: a hidden field for bots, and forms sent too fast.
            group.MapGet("/sensor.js", (HttpContext context) =>
            {
                context.Response.Headers.CacheControl = "public, max-age=3600";
                return Results.Text(SensorScript.Value, "text/javascript; charset=utf-8");
            }).AllowAnonymous();

            group.MapPost("/sensor", async (HttpContext context, IKiporaGuard guard) =>
            {
                var ip = KiporaGuardMiddleware.IpOf(context);
                if (!SensorLimit.Allow(ip ?? "?")) return Results.StatusCode(StatusCodes.Status429TooManyRequests);
                if (context.Request.ContentLength is null or > 2048) return Results.BadRequest();
                string raw;
                using (var reader = new StreamReader(context.Request.Body)) raw = await reader.ReadToEndAsync(context.RequestAborted);
                var report = SensorReport.Parse(raw);
                if (report is null) return Results.BadRequest();
                if (guard.Enabled) guard.Report(report.ToEvent(ip));
                return Results.NoContent();
            }).AllowAnonymous().DisableAntiforgery();
        }

        var alerts = group.MapGet("/alerts", async (GuardClient client, HttpContext context, CancellationToken ct) =>
        {
            context.Response.Headers.CacheControl = "no-store";
            if (!o.Enabled) return Results.Json(new { style = (object?)null, incidents = Array.Empty<object>() });
            try
            {
                var data = await client.AlertsAsync(ct);
                var link = o.AlertLink ?? $"{o.Url!.TrimEnd('/')}/studio#security/{{id}}";
                return Results.Json(new { style = data.GetProperty("style"), incidents = data.GetProperty("incidents"), link });
            }
            catch (HttpRequestException)
            {
                return Results.Json(new { error = "guard_unavailable", message = "Kipora Guard could not be reached" }, statusCode: 502);
            }
        });
        if (!string.IsNullOrWhiteSpace(o.AdminPolicy)) alerts.RequireAuthorization(o.AdminPolicy);
        else alerts.RequireAuthorization(p => p.RequireRole(o.AdminRole));
        return group;
    }

    /// <summary>Tells Guard who this request is about (for example the email in a login), so a failed login counts for that account too.</summary>
    public static void SetGuardUser(this HttpContext context, string? user)
    {
        if (!string.IsNullOrWhiteSpace(user)) context.Items[KiporaGuardMiddleware.UserItem] = user.Trim();
    }

    /// <summary>Reports an event about this request (address, method and path filled in), for example "login.succeeded".</summary>
    public static void ReportToGuard(this HttpContext context, string type, string? user = null, string? detail = null)
    {
        var guard = context.RequestServices.GetService<IKiporaGuard>();
        if (guard is not { Enabled: true }) return;
        guard.Report(new GuardEvent(type)
        {
            Ip = KiporaGuardMiddleware.IpOf(context),
            User = user ?? context.Items[KiporaGuardMiddleware.UserItem] as string,
            Method = context.Request.Method,
            Path = context.Request.Path.Value,
            Detail = detail,
        });
    }

    private static string? NullIfEmpty(string? s) => string.IsNullOrWhiteSpace(s) ? null : s;

    private static readonly Lazy<string> Widget = new(() => Resource("Kipora.Guard.guard-widget.js"));
    private static readonly Lazy<string> SensorScript = new(() => Resource("Kipora.Guard.guard-sensor.js"));
    private static readonly RateLimit SensorLimit = new(20);

    private static string Resource(string name)
    {
        using var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(name);
        if (stream is null) return $"/* Kipora Guard: {name} missing */";
        using var reader = new StreamReader(stream);
        return reader.ReadToEnd();
    }
}
