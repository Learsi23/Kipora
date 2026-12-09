namespace Tiendaza.Api.Shared.MultiTenancy;

public static class TenantConstants
{
    /// <summary>
    /// Rows shared by every tenant (system roles, default tax rates, seed data) belong
    /// to this tenant. It exists so that TenantId can stay NOT NULL everywhere:
    /// "global" becomes an explicit, queryable owner instead of a null that every
    /// query filter has to special-case.
    /// </summary>
    public static readonly Guid SystemTenantId = new("00000000-0000-0000-0000-000000000001");

    /// <summary>JWT claim carrying the tenant a token was issued for.</summary>
    public const string TenantClaimType = "tenant_id";

    /// <summary>Header used to pick a tenant on anonymous endpoints (login, register).</summary>
    public const string TenantHeader = "X-Tenant";
}