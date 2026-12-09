namespace Tiendaza.Api.Shared.MultiTenancy;

/// <inheritdoc />
public sealed class TenantContext : ITenantContext
{
    private Guid _tenantId = TenantConstants.SystemTenantId;

    public Guid TenantId => _tenantId;

    public bool IsResolved { get; private set; }

    public void SetTenant(Guid tenantId)
    {
        if (tenantId == Guid.Empty)
        {
            throw new ArgumentException("Tenant id cannot be empty.", nameof(tenantId));
        }

        _tenantId = tenantId;
        IsResolved = true;
    }
}