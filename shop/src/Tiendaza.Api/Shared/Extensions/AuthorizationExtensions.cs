using Tiendaza.Api.Shared.Security;

using Microsoft.AspNetCore.Authorization;

namespace Tiendaza.Api.Shared.Extensions;

public static class AuthorizationExtensions
{
    public static IServiceCollection AddCustomAuthorization(this IServiceCollection services)
    {
        var builder = services.AddAuthorizationBuilder()
            // Every endpoint requires authentication unless it opts out with
            // AllowAnonymous(). A new endpoint is therefore born protected: forgetting the
            // call makes it unreachable, which someone notices, rather than public,
            // which nobody notices.
            .SetFallbackPolicy(new AuthorizationPolicyBuilder()
                .RequireAuthenticatedUser()
                .Build())
            .AddPolicy(AppPolicies.AdminOnly, policy =>
                policy.RequireRole(AppRoles.Admin)
                    .RequireAssertion(context => context.User.Identity?.AuthenticationType != ApiKeyMiddleware.AuthenticationScheme));

        // One policy per scope: an administrator passes all of them, an API key only the
        // scopes it was created with.
        foreach (var scope in AppPolicies.Scopes)
        {
            builder.AddPolicy(scope, policy => policy.RequireAssertion(context =>
                context.User.IsInRole(AppRoles.Admin)
                || context.User.HasClaim(ApiKeyMiddleware.ScopeClaimType, scope)));
        }

        return services;
    }
}
