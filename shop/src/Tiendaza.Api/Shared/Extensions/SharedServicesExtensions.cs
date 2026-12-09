using FluentValidation;

using Tiendaza.Api.Shared.Auditing;
using Tiendaza.Api.Shared.Email;
using Tiendaza.Api.Shared.Errors;
using Tiendaza.Api.Shared.MultiTenancy;
using Tiendaza.Api.Shared.Security;

using Microsoft.AspNetCore.Http.Features;

namespace Tiendaza.Api.Shared.Extensions;

public static class SharedServicesExtensions
{
    public static IServiceCollection AddCustomShared(this IServiceCollection services)
    {
        services.AddHttpContextAccessor();
        services.AddMemoryCache();

        // Injected rather than calling DateTime.UtcNow, so that token expiry and lockout
        // windows can be tested without waiting for real time to pass.
        services.TryAddTimeProvider();

        services.AddScoped<ITenantContext, TenantContext>();
        services.AddScoped<ITenantStore, TenantStore>();
        services.AddScoped<ICurrentUser, CurrentUser>();

        // "Today" in the shop's own time zone, for sales, the AI chat and the agents.
        services.AddScoped<Time.ShopClock>();
        services.AddScoped<IEmailSender, LoggingEmailSender>();

        // Who did what: every change that matters in an audit is recorded with it.
        services.AddScoped<IAuditLog, AuditLog>();

        services.AddValidatorsFromAssembly(typeof(SharedServicesExtensions).Assembly, includeInternalTypes: true);

        return services;
    }

    public static IServiceCollection AddCustomProblemDetails(this IServiceCollection services)
    {
        services.AddExceptionHandler<GlobalExceptionHandler>();

        return services.AddProblemDetails(options =>
            options.CustomizeProblemDetails = context =>
            {
                context.ProblemDetails.Instance ??=
                    $"{context.HttpContext.Request.Method} {context.HttpContext.Request.Path}";

                context.ProblemDetails.Extensions["traceId"] =
                    context.HttpContext.Features.Get<IHttpActivityFeature>()?.Activity.Id
                    ?? context.HttpContext.TraceIdentifier;
            });
    }

    private static IServiceCollection TryAddTimeProvider(this IServiceCollection services)
    {
        services.AddSingleton(TimeProvider.System);

        return services;
    }
}