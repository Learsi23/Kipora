using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Starter.Api.Shared.Persistence.Providers;

public sealed class SqlServerProviderStrategy : IDatabaseProviderStrategy
{
    public DatabaseProvider Provider => DatabaseProvider.SqlServer;

    public void Configure(DbContextOptionsBuilder builder, DatabaseOptions options) =>
        builder
            .UseSqlServer(options.ConnectionString, sqlServer =>
            {
                sqlServer.MigrationsHistoryTable("__ef_migrations_history");
                sqlServer.EnableRetryOnFailure(options.MaxRetryCount);
                sqlServer.CommandTimeout(options.CommandTimeoutSeconds);
            })
            .UseSnakeCaseNamingConvention();

    /// <summary>
    /// SQL Server has no system column to borrow, so this adds a real <c>rowversion</c>.
    /// It is still a shadow property: the entities never see it.
    /// </summary>
    public void ApplyConcurrencyToken(EntityTypeBuilder entity) =>
        entity
            .Property<byte[]>("row_version")
            .HasColumnName("row_version")
            .IsRowVersion();

    /// <summary>SQL Server has no boolean type, so a bit column has to be compared.</summary>
    public string BooleanIsTrue(string columnName) => $"{columnName} = 1";

    public void AddHealthCheck(IHealthChecksBuilder builder, string connectionString) =>
        builder.AddSqlServer(connectionString, name: "database", tags: ["ready"]);
}