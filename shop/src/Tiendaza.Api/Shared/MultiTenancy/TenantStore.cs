using Tiendaza.Api.Shared.Persistence;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;

namespace Tiendaza.Api.Shared.MultiTenancy;

/// <summary>
/// Tenant lookups happen on every request, so they are cached briefly. The window is
/// short on purpose: disabling a tenant should take effect in seconds, not on restart.
/// </summary>
public sealed class TenantStore(AppDbContext dbContext, IMemoryCache cache) : ITenantStore
{
    private static readonly TimeSpan CacheDuration = TimeSpan.FromMinutes(1);

    public Task<Tenant?> FindBySlugAsync(string slug, CancellationToken cancellationToken = default)
    {
        // Slugs are stored lowercase, so normalising once here keeps the comparison a
        // plain equality the database can serve from the index.
        var normalized = slug.Trim().ToLowerInvariant();

        return GetOrAddAsync(
            $"tenant:slug:{normalized}",
            () => dbContext.Tenants
                .AsNoTracking()
                .FirstOrDefaultAsync(t => t.Slug == normalized, cancellationToken));
    }

    public Task<Tenant?> FindByIdAsync(Guid tenantId, CancellationToken cancellationToken = default) =>
        GetOrAddAsync(
            $"tenant:id:{tenantId}",
            () => dbContext.Tenants
                .AsNoTracking()
                .FirstOrDefaultAsync(t => t.Id == tenantId, cancellationToken));

    public void Invalidate(Tenant tenant)
    {
        cache.Remove($"tenant:id:{tenant.Id}");
        cache.Remove($"tenant:slug:{tenant.Slug}");
    }

    private async Task<Tenant?> GetOrAddAsync(string key, Func<Task<Tenant?>> factory)
    {
        if (cache.TryGetValue(key, out Tenant? cached))
        {
            return cached;
        }

        var tenant = await factory();

        // A miss is cached too, so an unknown slug cannot be replayed to hammer the database.
        cache.Set(key, tenant, CacheDuration);

        return tenant;
    }
}