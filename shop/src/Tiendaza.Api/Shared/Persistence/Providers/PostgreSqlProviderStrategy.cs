using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Tiendaza.Api.Shared.Persistence.Providers;

public sealed class PostgreSqlProviderStrategy : IDatabaseProviderStrategy
{
    public DatabaseProvider Provider => DatabaseProvider.PostgreSql;

    public void Configure(DbContextOptionsBuilder builder, DatabaseOptions options) =>
        builder
            .UseNpgsql(options.ConnectionString, npgsql =>
            {
                npgsql.MigrationsHistoryTable("__ef_migrations_history");
                npgsql.EnableRetryOnFailure(options.MaxRetryCount);
                npgsql.CommandTimeout(options.CommandTimeoutSeconds);
            })
            // Applied on every provider, not just this one, so that column names are
            // identical everywhere and the raw SQL in filtered indexes stays portable.
            .UseSnakeCaseNamingConvention();

    /// <summary>
    /// <c>xmin</c> is a system column PostgreSQL maintains itself, so this costs no
    /// storage and no writes.
    /// </summary>
    public void ApplyConcurrencyToken(EntityTypeBuilder entity) =>
        entity
            .Property<uint>("xmin")
            .HasColumnName("xmin")
            .HasColumnType("xid")
            .ValueGeneratedOnAddOrUpdate()
            .IsConcurrencyToken();

    public string BooleanIsTrue(string columnName) => columnName;

    public void AddHealthCheck(IHealthChecksBuilder builder, string connectionString) =>
        builder.AddNpgSql(connectionString, name: "database", tags: ["ready"]);
}