using Starter.Api.Shared.Extensions;
using Starter.Api.Shared.MultiTenancy;
using Starter.Api.Shared.Persistence.Providers;

using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Design;

namespace Starter.Api.Shared.Persistence;

/// <summary>
/// Used only by <c>dotnet ef</c>. It reads exactly the same configuration the application
/// does, so a migration is always generated for the provider the app is configured to use
/// — there is no second place to remember to change.
/// </summary>
public sealed class DesignTimeDbContextFactory : IDesignTimeDbContextFactory<AppDbContext>
{
    public AppDbContext CreateDbContext(string[] args)
    {
        var configuration = new ConfigurationBuilder()
            .SetBasePath(Directory.GetCurrentDirectory())
            .AddJsonFile("appsettings.json", optional: true)
            .AddJsonFile("appsettings.Development.json", optional: true)
            .AddEnvironmentVariables()
            .Build();

        var options = PersistenceExtensions.ReadDatabaseOptions(configuration);

        if (string.IsNullOrWhiteSpace(options.ConnectionString))
        {
            // Migrations are generated from the model, not from a live database, so a
            // placeholder is enough to satisfy the provider at design time.
            options.ConnectionString = options.Provider == DatabaseProvider.SqlServer
                ? @"Server=(localdb)\mssqllocaldb;Database=design_time"
                : "Host=localhost;Database=design_time";
        }

        var strategy = DatabaseProviderStrategyFactory.Create(options.Provider);
        var builder = new DbContextOptionsBuilder<AppDbContext>();

        strategy.Configure(builder, options);

        return new AppDbContext(builder.Options, new TenantContext(), strategy);
    }
}