using System.Net;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Http;

namespace Kipora.Guard;

/// <summary>
/// Refuses blocked addresses (403) and tells Guard about the requests that matter: errors (4xx/5xx) and
/// attack-looking addresses. It never reads request bodies. Kipora runs its own detectors on what it gets.
/// </summary>
public sealed partial class KiporaGuardMiddleware(RequestDelegate next, IKiporaGuard guard)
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

        await next(context);

        var status = context.Response.StatusCode;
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
