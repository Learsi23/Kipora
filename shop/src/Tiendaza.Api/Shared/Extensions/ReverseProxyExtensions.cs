using Microsoft.AspNetCore.HttpOverrides;

namespace Tiendaza.Api.Shared.Extensions;

/// <summary>
/// In production the chain is: Internet → Caddy (TLS) → Next.js → this API.
/// <para>
/// The API must know the REAL client address, or the per-address login limit becomes one
/// shared bucket for every user (they would all appear to come from the Next.js server).
/// Next.js passes X-Forwarded-For through unchanged but does not add one itself, and a
/// client can send any value it likes. So the header is trusted only when the direct
/// caller is on a network we name here, and Caddy, at the edge, must overwrite whatever
/// the client sent.
/// </para>
/// </summary>
public static class ReverseProxyExtensions
{
    public static IServiceCollection AddCustomReverseProxy(this IServiceCollection services, IConfiguration configuration)
    {
        var networks = configuration.GetSection("ReverseProxy:TrustedNetworks").Get<string[]>() ?? [];

        services.Configure<ForwardedHeadersOptions>(options =>
        {
            options.ForwardedHeaders = ForwardedHeaders.XForwardedFor;

            // Only the last hop (the one our own proxy added or passed on) is believed.
            options.ForwardLimit = 1;

            // Loopback stays trusted by default; the Docker network of Next.js is added here.
            foreach (var network in networks)
            {
                options.KnownIPNetworks.Add(System.Net.IPNetwork.Parse(network));
            }
        });

        return services;
    }

    /// <summary>
    /// TLS ends at Caddy; the hop from Next.js to the API is plain HTTP on a private network
    /// that is never exposed. Redirecting that hop to HTTPS would break every call.
    /// </summary>
    public static bool TlsTerminatedUpstream(this IConfiguration configuration) =>
        configuration.GetValue("ReverseProxy:TlsTerminatedUpstream", false);
}
