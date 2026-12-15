namespace Tiendaza.Api.Shared.MultiTenancy;

public interface ITenantStore
{
    Task<Tenant?> FindBySlugAsync(string slug, CancellationToken cancellationToken = default);

    Task<Tenant?> FindByIdAsync(Guid tenantId, CancellationToken cancellationToken = default);

    /// <summary>
    /// Drops the cached copy at once. Call it after switching a tenant off, or the old
    /// "active" answer would keep letting requests through until the cache expires.
    /// </summary>
    void Invalidate(Tenant tenant);
}