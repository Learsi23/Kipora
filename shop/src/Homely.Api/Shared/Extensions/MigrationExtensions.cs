using Tiendaza.Api.Shared.MultiTenancy;
using Tiendaza.Api.Shared.Persistence;
using Tiendaza.Api.Shared.Persistence.Providers;

using Microsoft.EntityFrameworkCore;

namespace Tiendaza.Api.Shared.Extensions;

public static class MigrationExtensions
{
    /// <summary>
    /// Development convenience only. In production migrations run as their own deploy
    /// step: applying them from the app means every instance races to migrate on startup,
    /// and a failed migration takes the whole service down instead of one pipeline job.
    /// <para>
    /// Migrations run as the OWNER role (<c>Database:MigrationConnectionString</c>), because
    /// the app role is not allowed to create or alter tables. The seeder then runs as the app.
    /// </para>
    /// </summary>
    public static async Task MigrateAndSeedAsync(this WebApplication app)
    {
        var options = PersistenceExtensions.ReadDatabaseOptions(app.Configuration);
        var ownerConnection = app.Configuration["Database:MigrationConnectionString"];

        if (string.IsNullOrWhiteSpace(ownerConnection))
        {
            throw new InvalidOperationException("Set Database:MigrationConnectionString (the owner role) to migrate.");
        }

        var strategy = DatabaseProviderStrategyFactory.Create(options.Provider);
        var builder = new DbContextOptionsBuilder<AppDbContext>();
        strategy.Configure(builder, new DatabaseOptions
        {
            Provider = options.Provider,
            ConnectionString = ownerConnection,
            MaxRetryCount = options.MaxRetryCount,
            CommandTimeoutSeconds = options.CommandTimeoutSeconds
        });

        await using (var ownerContext = new AppDbContext(builder.Options, new TenantContext(), strategy))
        {
            await ownerContext.Database.MigrateAsync();
        }

        using var scope = app.Services.CreateScope();
        await scope.ServiceProvider.GetRequiredService<DatabaseSeeder>().SeedAsync();
    }
}
