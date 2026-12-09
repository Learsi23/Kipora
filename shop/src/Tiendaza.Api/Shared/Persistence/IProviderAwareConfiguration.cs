using Tiendaza.Api.Shared.Persistence.Providers;

using Microsoft.EntityFrameworkCore;

namespace Tiendaza.Api.Shared.Persistence;

/// <summary>
/// The companion to <see cref="IEntityTypeConfiguration{TEntity}"/> for the rare mapping
/// that cannot be written the same way on every database.
/// <para>
/// EF's assembly scanning can only instantiate parameterless configurations, so anything
/// needing the provider implements this instead and is discovered by the same pass.
/// </para>
/// </summary>
public interface IProviderAwareConfiguration
{
    void Configure(ModelBuilder modelBuilder, IDatabaseProviderStrategy provider);
}