using System.Security.Claims;

using Starter.Api.Shared.MultiTenancy;
using Starter.Api.Shared.Persistence;

using Microsoft.EntityFrameworkCore;

namespace Starter.Api.Shared.Security;

/// <summary>
/// Authenticates service-to-service callers presenting <c>X-API-KEY</c>.
/// <para>
/// Runs before authorization and only ever adds an identity: a request with no key, or
/// with a bad one, is left anonymous rather than rejected here, so that endpoints keep
/// deciding what they require. A bad key that returned 401 immediately would also make
/// this middleware a probe for which prefixes exist.
/// </para>
/// </summary>
public sealed class ApiKeyMiddleware(RequestDelegate next, ILogger<ApiKeyMiddleware> logger)
{
    public const string HeaderName = "X-API-KEY";
    public const string AuthenticationScheme = "ApiKey";
    public const string ScopeClaimType = "api_scope";

    public async Task InvokeAsync(HttpContext context, AppDbContext dbContext, ITenantContext tenantContext, TimeProvider clock)
    {
        if (!context.Request.Headers.TryGetValue(HeaderName, out var header)
            || string.IsNullOrWhiteSpace(header))
        {
            await next(context);
            return;
        }

        // Format is "<prefix>.<secret>": the prefix is an indexed lookup, the secret is
        // what is actually verified. Without a prefix every request would have to hash
        // against every stored key.
        var parts = header.ToString().Split('.', 2);

        if (parts.Length == 2)
        {
            var key = await dbContext.ApiKeys
                .IgnoreQueryFilters()
                .FirstOrDefaultAsync(k => k.Prefix == parts[0] && k.DeletedAt == null, context.RequestAborted);

            if (key is not null && key.IsActive(clock) && SecureHash.Verify(parts[1], key.KeyHash))
            {
                tenantContext.SetTenant(key.TenantId);
                context.User = BuildPrincipal(key);

                key.LastUsedAt = clock.GetUtcNow();
                await dbContext.SaveChangesAsync(context.RequestAborted);
            }
            else
            {
                logger.LogWarning("Rejected API key with prefix {Prefix}.", parts[0]);
            }
        }

        await next(context);
    }

    private static ClaimsPrincipal BuildPrincipal(ApiKey key)
    {
        var claims = new List<Claim>
        {
            new(ClaimTypes.NameIdentifier, key.Id.ToString()),
            new(ClaimTypes.Name, key.Name),
            new(TenantConstants.TenantClaimType, key.TenantId.ToString())
        };

        claims.AddRange(key.GetScopes().Select(scope => new Claim(ScopeClaimType, scope)));

        return new ClaimsPrincipal(new ClaimsIdentity(claims, AuthenticationScheme));
    }
}