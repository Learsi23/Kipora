namespace Tiendaza.Api.Shared.Middleware;

/// <summary>
/// Response hardening headers. They cost nothing and close off whole classes of attack
/// that are otherwise only mitigated in the client.
/// </summary>
public sealed class SecurityHeadersMiddleware(RequestDelegate next)
{
    public async Task InvokeAsync(HttpContext context)
    {
        var headers = context.Response.Headers;

        // Stops the browser guessing a content type and executing a JSON response as script.
        headers["X-Content-Type-Options"] = "nosniff";

        // Legacy clickjacking defence; the CSP frame-ancestors below covers modern browsers.
        headers["X-Frame-Options"] = "DENY";

        // Never leak the full URL (which may contain ids) to a third-party site.
        headers["Referrer-Policy"] = "no-referrer";

        // An API serves data, not pages: nothing here should ever be framed or run scripts.
        // The one exception is the Scalar docs page (Development only), which needs its own
        // scripts and styles from this same origin.
        headers["Content-Security-Policy"] = context.Request.Path.StartsWithSegments("/scalar")
            ? "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'"
            : "default-src 'none'; frame-ancestors 'none'";

        headers["Permissions-Policy"] = "geolocation=(), camera=(), microphone=()";

        // Kestrel advertises itself by default; version numbers only help an attacker.
        headers.Remove("Server");

        await next(context);
    }
}