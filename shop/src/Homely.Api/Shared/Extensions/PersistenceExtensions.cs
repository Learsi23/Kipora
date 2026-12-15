using Tiendaza.Api.Shared.Persistence;
using Tiendaza.Api.Shared.Persistence.Interceptors;
using Tiendaza.Api.Shared.Persistence.Providers;

namespace Tiendaza.Api.Shared.Extensions;

public static class PersistenceExtensions
{
    public static IServiceCollection AddCustomPersistence(this IServiceCollection services, IConfiguration configuration)
    {
        var options = ReadDatabaseOptions(configuration);

        services.AddOptions<DatabaseOptions>()
            .Configure(o =>
            {
                o.Provider = options.Provider;
                o.ConnectionString = options.ConnectionString;
                o.MaxRetryCount = options.MaxRetryCount;
                o.CommandTimeoutSeconds = options.CommandTimeoutSeconds;
            })
            .ValidateDataAnnotations()
            // A missing connection string should stop a deployment, not surprise the first
            // request that touches the database.
            .ValidateOnStart();

        // Registered so that the model builder, health checks and anything else can ask
        // the strategy instead of switching on the provider themselves.
        var strategy = DatabaseProviderStrategyFactory.Create(options.Provider);
        services.AddSingleton(strategy);

        services.AddScoped<AuditingInterceptor>();
        services.AddScoped<TenantInterceptor>();
        services.AddScoped<TenantSessionInterceptor>();

        services.AddDbContext<AppDbContext>((provider, builder) =>
        {
            strategy.Configure(builder, options);

            builder.AddInterceptors(
                provider.GetRequiredService<AuditingInterceptor>(),
                provider.GetRequiredService<TenantInterceptor>(),
                provider.GetRequiredService<TenantSessionInterceptor>());
        });

        services.AddScoped<DatabaseSeeder>();

        // Fail closed: the API does not start on a database role that can bypass RLS.
        services.AddHostedService<RowLevelSecurityStartupCheck>();

        return services;
    }

    /// <summary>
    /// Reads the database settings, accepting the idiomatic <c>ConnectionStrings:Default</c>
    /// as well as <c>Database:ConnectionString</c>, because a hosting platform that injects
    /// connection strings usually only knows about the former.
    /// </summary>
    public static DatabaseOptions ReadDatabaseOptions(IConfiguration configuration)
    {
        var options = new DatabaseOptions();
        configuration.GetSection(DatabaseOptions.SectionName).Bind(options);

        if (string.IsNullOrWhiteSpace(options.ConnectionString))
        {
            options.ConnectionString = configuration.GetConnectionString("Default") ?? string.Empty;
        }

        return options;
    }
}