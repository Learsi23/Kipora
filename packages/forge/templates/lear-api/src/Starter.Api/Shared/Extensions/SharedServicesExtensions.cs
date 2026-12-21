using FluentValidation;

using Starter.Api.Shared.Auditing;
using Starter.Api.Shared.Email;
using Starter.Api.Shared.Errors;
using Starter.Api.Shared.MultiTenancy;
using Starter.Api.Shared.Security;
using Starter.Api.Shared.Storage;

using Microsoft.AspNetCore.Http.Features;

namespace Starter.Api.Shared.Extensions;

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
        services.AddScoped<IFileStorage, LocalFileStorage>();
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