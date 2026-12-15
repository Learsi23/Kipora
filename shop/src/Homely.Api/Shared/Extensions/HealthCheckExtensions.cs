using Tiendaza.Api.Shared.Persistence.Providers;

namespace Tiendaza.Api.Shared.Extensions;

public static class HealthCheckExtensions
{
    public static IServiceCollection AddCustomHealthChecks(this IServiceCollection services, IConfiguration configuration)
    {
        var options = PersistenceExtensions.ReadDatabaseOptions(configuration);
        var strategy = DatabaseProviderStrategyFactory.Create(options.Provider);

        // Tagged so that "is the process up" and "can it serve traffic" stay separate: an
        // orchestrator that restarts a container because the database blinked turns a brief
        // outage into a crash loop.
        strategy.AddHealthCheck(services.AddHealthChecks(), options.ConnectionString);

        return services;
    }

    public static WebApplication MapCustomHealthChecks(this WebApplication app)
    {
        app.MapHealthChecks("/health/live", new Microsoft.AspNetCore.Diagnostics.HealthChecks.HealthCheckOptions
        {
            Predicate = _ => false
        }).AllowAnonymous();

        app.MapHealthChecks("/health/ready", new Microsoft.AspNetCore.Diagnostics.HealthChecks.HealthCheckOptions
        {
            Predicate = check => check.Tags.Contains("ready")
        }).AllowAnonymous();

        return app;
    }
}