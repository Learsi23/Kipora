using System.Security.Claims;

namespace Tiendaza.Api.Shared.MultiTenancy;

/// <summary>
/// Decides which tenant the request belongs to. Must run AFTER authentication:
/// for an authenticated caller the tenant comes from the signed token and nothing
/// else, because a header is attacker-controlled and a claim is not.
/// </summary>
public sealed class TenantResolutionMiddleware(RequestDelegate next, ILogger<TenantResolutionMiddleware> logger)
{
    public async Task InvokeAsync(HttpContext context, ITenantContext tenantContext, ITenantStore tenantStore)
    {
        var resolved = context.User.Identity?.IsAuthenticated == true
            ? await ResolveFromClaimsAsync(context, tenantStore)
            : await ResolveFromHeaderAsync(context, tenantStore);

        if (resolved is null)
        {
            // Anonymous requests without a usable tenant hint stay on the system tenant.
            // Authenticated ones have already been short-circuited below.
            if (context.Response.HasStarted || context.Response.StatusCode is StatusCodes.Status401Unauthorized
                or StatusCodes.Status403Forbidden)
            {
                return;
            }

            await next(context);
            return;
        }

        if (!resolved.IsActive)
        {
            logger.LogWarning("Rejected request for disabled tenant {TenantId}.", resolved.Id);
            context.Response.StatusCode = StatusCodes.Status403Forbidden;
            return;
        }

        tenantContext.SetTenant(resolved.Id);
        await next(context);
    }

    private async Task<Tenant?> ResolveFromClaimsAsync(HttpContext context, ITenantStore tenantStore)
    {
        var claim = context.User.FindFirstValue(TenantConstants.TenantClaimType);

        if (!Guid.TryParse(claim, out var tenantId))
        {
            logger.LogWarning("Authenticated request carried no usable {Claim} claim.", TenantConstants.TenantClaimType);
            context.Response.StatusCode = StatusCodes.Status401Unauthorized;
            return null;
        }

        // A header that disagrees with the token is either a bug or an attempt to
        // reach another tenant with a valid token. Both deserve a hard failure.
        if (context.Request.Headers.TryGetValue(TenantConstants.TenantHeader, out var header)
            && !string.IsNullOrWhiteSpace(header)
            && await tenantStore.FindBySlugAsync(header.ToString(), context.RequestAborted) is { } headerTenant
            && headerTenant.Id != tenantId)
        {
            logger.LogWarning(
                "Blocked cross-tenant attempt: token tenant {TokenTenant}, header tenant {HeaderTenant}.",
                tenantId,
                headerTenant.Id);
            context.Response.StatusCode = StatusCodes.Status403Forbidden;
            return null;
        }

        return await tenantStore.FindByIdAsync(tenantId, context.RequestAborted);
    }

    private static async Task<Tenant?> ResolveFromHeaderAsync(HttpContext context, ITenantStore tenantStore)
    {
        if (!context.Request.Headers.TryGetValue(TenantConstants.TenantHeader, out var header))
        {
            return null;
        }

        var value = header.ToString();

        return string.IsNullOrWhiteSpace(value)
            ? null
            : await tenantStore.FindBySlugAsync(value, context.RequestAborted);
    }
}