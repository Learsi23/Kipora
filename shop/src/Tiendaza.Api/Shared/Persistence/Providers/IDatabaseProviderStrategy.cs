using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Tiendaza.Api.Shared.Persistence.Providers;

/// <summary>
/// Every place the codebase would otherwise have to know which database it is talking to.
/// <para>
/// Adding an engine means writing one of these and adding a case to the factory; no
/// service, entity, query or configuration class changes.
/// </para>
/// </summary>
public interface IDatabaseProviderStrategy
{
    DatabaseProvider Provider { get; }

    /// <summary>Points the context at the database and applies provider-specific options.</summary>
    void Configure(DbContextOptionsBuilder builder, DatabaseOptions options);

    /// <summary>
    /// Adds an optimistic concurrency token to an entity. PostgreSQL exposes the system
    /// column <c>xmin</c>; SQL Server needs a real <c>rowversion</c> column. Both are
    /// shadow properties, so entities stay free of storage details either way.
    /// </summary>
    void ApplyConcurrencyToken(EntityTypeBuilder entity);

    /// <summary>
    /// Renders a boolean column as a predicate for a filtered index. PostgreSQL accepts
    /// the column on its own; SQL Server has no boolean type and needs <c>= 1</c>.
    /// </summary>
    string BooleanIsTrue(string columnName);

    /// <summary>Registers the health check that proves the database is reachable.</summary>
    void AddHealthCheck(IHealthChecksBuilder builder, string connectionString);
}