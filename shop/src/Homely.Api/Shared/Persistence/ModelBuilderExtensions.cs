using System.Reflection;

using Tiendaza.Api.Shared.Domain;
using Tiendaza.Api.Shared.Persistence.Providers;

using Microsoft.EntityFrameworkCore;

namespace Tiendaza.Api.Shared.Persistence;

/// <summary>
/// Conventions applied to every entity in the model. They are applied by reflection on
/// purpose: a filter written by hand entity-by-entity is a filter someone will forget
/// to add to the next entity, and a forgotten tenant filter is a data leak.
/// </summary>
public static class ModelBuilderExtensions
{
    /// <summary>
    /// Runs the configurations that need to know which database they are mapping to,
    /// discovered the same way EF discovers the ordinary ones.
    /// </summary>
    public static void ApplyProviderAwareConfigurations(
        this ModelBuilder modelBuilder,
        Assembly assembly,
        IDatabaseProviderStrategy provider)
    {
        var configurations = assembly.GetTypes()
            .Where(t => t is { IsClass: true, IsAbstract: false }
                        && typeof(IProviderAwareConfiguration).IsAssignableFrom(t)
                        && t.GetConstructor(Type.EmptyTypes) is not null);

        foreach (var type in configurations)
        {
            ((IProviderAwareConfiguration)Activator.CreateInstance(type)!).Configure(modelBuilder, provider);
        }
    }

    public static void ApplyGlobalFilters(this ModelBuilder modelBuilder, AppDbContext context)
    {
        foreach (var entityType in modelBuilder.Model.GetEntityTypes())
        {
            var clrType = entityType.ClrType;

            var isTenantScoped = typeof(ITenantEntity).IsAssignableFrom(clrType);
            var isSoftDeletable = typeof(ISoftDeletable).IsAssignableFrom(clrType);

            var method = (isTenantScoped, isSoftDeletable) switch
            {
                (true, true) => nameof(ApplyTenantAndSoftDeleteFilter),
                (true, false) => nameof(ApplyTenantFilter),
                (false, true) => nameof(ApplySoftDeleteFilter),
                _ => null
            };

            if (method is null)
            {
                continue;
            }

            typeof(ModelBuilderExtensions)
                .GetMethod(method, BindingFlags.NonPublic | BindingFlags.Static)!
                .MakeGenericMethod(clrType)
                .Invoke(null, [modelBuilder, context]);
        }
    }

    /// <summary>
    /// Gives every table optimistic concurrency protection. What that means physically is
    /// the provider's business: a borrowed system column on PostgreSQL, a real rowversion
    /// on SQL Server. Either way it is a shadow property, so no entity carries it.
    /// </summary>
    public static void ApplyConcurrencyTokens(this ModelBuilder modelBuilder, IDatabaseProviderStrategy strategy)
    {
        foreach (var entityType in modelBuilder.Model.GetEntityTypes()
                     .Where(e => e.ClrType.IsClass && !e.IsOwned() && e.FindPrimaryKey() is not null))
        {
            strategy.ApplyConcurrencyToken(modelBuilder.Entity(entityType.ClrType));
        }
    }

    // The filters below close over the context instance rather than over a captured
    // constant, which is what lets EF re-evaluate the tenant per query instead of
    // baking the first request's tenant into the cached query plan.
    private static void ApplyTenantFilter<TEntity>(ModelBuilder modelBuilder, AppDbContext context)
        where TEntity : class, ITenantEntity =>
        modelBuilder.Entity<TEntity>().HasQueryFilter(e => e.TenantId == context.CurrentTenantId);

    private static void ApplySoftDeleteFilter<TEntity>(ModelBuilder modelBuilder, AppDbContext context)
        where TEntity : class, ISoftDeletable =>
        modelBuilder.Entity<TEntity>().HasQueryFilter(e => e.DeletedAt == null);

    private static void ApplyTenantAndSoftDeleteFilter<TEntity>(ModelBuilder modelBuilder, AppDbContext context)
        where TEntity : class, ITenantEntity, ISoftDeletable =>
        modelBuilder.Entity<TEntity>()
            .HasQueryFilter(e => e.TenantId == context.CurrentTenantId && e.DeletedAt == null);
}