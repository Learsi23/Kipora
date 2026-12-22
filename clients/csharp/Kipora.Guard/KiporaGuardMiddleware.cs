using System.Net;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Options;

namespace Kipora.Guard;

/// <summary>
/// Refuses blocked addresses (403) and tells Guard about the requests that matter: errors (4xx/5xx),
/// attack-looking addresses, and form or JSON fields that look like an attack (never password-like fields).
/// Kipora runs its own detectors on what it gets. It never changes a request.
/// </summary>
public sealed partial class KiporaGuardMiddleware(RequestDelegate next, IKiporaGuard guard, IOptions<KiporaGuardOptions> options)
{
    internal const string UserItem = "Kipora.Guard.User";

    // Only to decide whether a normal (2xx/3xx) request is worth sending; Kipora decides what it is.
    [GeneratedRegex(@"(\.\./|\.\.\\|%2e%2e|%00|<script|javascript:|union(\s|\+|%20)+select|'\s*or\s|/\.env|/\.git|/wp-(login|admin)|phpmyadmin|/cgi-bin|/actuator|/\.aws|/etc/passwd|/server-status)", RegexOptions.IgnoreCase)]
    private static partial Regex Suspicious();

    public async Task InvokeAsync(HttpContext context)
    {
        if (!guard.Enabled)
        {
            await next(context);
            return;
        }

        var ip = IpOf(context);
        if (guard.IsBlocked(ip: ip) is not null)
        {
            context.Response.StatusCode = StatusCodes.Status403Forbidden;
            context.Response.ContentType = "application/json; charset=utf-8";
            await context.Response.WriteAsync("""{"error":"blocked","message":"Access from this address is blocked for now."}""");
            return;
        }

        // Read small form and JSON bodies once, then give them back to the app untouched.
        string? body = null;
        var o = options.Value;
        var req = context.Request;
        if (o.InspectBodies && (HttpMethods.IsPost(req.Method) || HttpMethods.IsPut(req.Method) || HttpMethods.IsPatch(req.Method))
            && req.ContentLength is > 0 && req.ContentLength <= o.MaxBodyBytes
            && req.ContentType is { } ct && (ct.Contains("application/x-www-form-urlencoded", StringComparison.OrdinalIgnoreCase) || ct.Contains("json", StringComparison.OrdinalIgnoreCase)))
        {
            req.EnableBuffering();
            using (var reader = new StreamReader(req.Body, leaveOpen: true)) body = await reader.ReadToEndAsync(context.RequestAborted);
            req.Body.Position = 0;
        }

        await next(context);

        var status = context.Response.StatusCode;
        if (body is not null)
        {
            var found = FormInspector.Inspect(body, req.ContentType);
            foreach (var (field, sample) in found.Suspicious)
            {
                guard.Report(new GuardEvent("input.suspicious")
                {
                    Ip = ip, User = context.Items[UserItem] as string, Method = req.Method, Path = req.Path.Value, Status = status, Field = field, Sample = sample, FromRequest = true,
                });
            }
            if (found.Honeypot)
            {
                guard.Report(new GuardEvent("form.bot") { Ip = ip, Method = req.Method, Path = req.Path.Value, Status = status, Detail = "the hidden field people never see was filled in", FromRequest = true });
            }
        }
        var path = context.Request.Path.Value + context.Request.QueryString.Value;
        var attack = Suspicious().IsMatch(Uri.UnescapeDataString(path));
        if (!attack && status < 400) return;
        var type = attack ? "http.request" : status switch
        {
            401 => "token.rejected",
            403 => "access.denied",
            429 => "rate.limited",
            _ => "http.request",
        };
        guard.Report(new GuardEvent(type)
        {
            Ip = ip,
            User = context.Items[UserItem] as string,
            Method = context.Request.Method,
            Path = path.Length > 500 ? path[..500] : path,
            Status = status,
            FromRequest = true,
        });
    }

    /// <summary>The caller's address. Behind a proxy, add UseForwardedHeaders() first so this is the visitor's.</summary>
    internal static string? IpOf(HttpContext context)
    {
        var ip = context.Connection.RemoteIpAddress;
        if (ip is null) return null;
        if (ip.IsIPv4MappedToIPv6) ip = ip.MapToIPv4();
        return ip.ToString();
    }
}
