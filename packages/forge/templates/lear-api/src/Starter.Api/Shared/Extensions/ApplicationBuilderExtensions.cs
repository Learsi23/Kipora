using Kipora.Guard;

using Starter.Api.Shared.Middleware;
using Starter.Api.Shared.MultiTenancy;
using Starter.Api.Shared.Security;

namespace Starter.Api.Shared.Extensions;

public static class ApplicationBuilderExtensions
{
    /// <summary>
    /// The pipeline order is the security boundary, so it lives in one place rather than
    /// spread across Program.cs:
    /// exception handling first (so everything after it is covered), then response
    /// hardening, then identity (API key, authentication), then the tenant, which needs the
    /// authenticated principal to exist before it can trust a tenant claim.
    /// </summary>
    public static WebApplication UseCustomPipeline(this WebApplication app)
    {
        // First of all: every later step (rate limiting, logs) must see the real client address.
        app.UseForwardedHeaders();

        // Right after: blocked addresses are refused before anything else runs, and every
        // failed login, rejected token or scan further down is reported to Kipora Guard.
        app.UseKiporaGuard();

        app.UseExceptionHandler();
        app.UseStatusCodePages();

        app.UseMiddleware<SecurityHeadersMiddleware>();
        app.UseMiddleware<CorrelationIdMiddleware>();

        if (!app.Environment.IsDevelopment() && !app.Configuration.TlsTerminatedUpstream())
        {
            app.UseHsts();
            app.UseHttpsRedirection();
        }

        app.UseCors(CorsExtensions.PolicyName);
        app.UseRateLimiter();

        app.UseMiddleware<ApiKeyMiddleware>();
        app.UseAuthentication();

        // After authentication: an authenticated caller's tenant comes from the signed
        // token, and that claim does not exist before this point.
        app.UseMiddleware<TenantResolutionMiddleware>();

        app.UseAuthorization();

        return app;
    }
}