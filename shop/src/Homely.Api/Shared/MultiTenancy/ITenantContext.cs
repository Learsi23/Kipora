namespace Tiendaza.Api.Shared.MultiTenancy;

/// <summary>
/// The tenant the current request operates on. Scoped: one value per request.
/// </summary>
public interface ITenantContext
{
    /// <summary>
    /// Resolved tenant, or <see cref="TenantConstants.SystemTenantId"/> when the request
    /// has not been attributed to a tenant. Reads are always filtered by this value.
    /// </summary>
    Guid TenantId { get; }

    bool IsResolved { get; }

    void SetTenant(Guid tenantId);
}