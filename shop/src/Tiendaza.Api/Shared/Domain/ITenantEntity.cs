namespace Tiendaza.Api.Shared.Domain;

/// <summary>
/// Marks a row as belonging to exactly one tenant.
/// <para>
/// TenantId is deliberately non-nullable: a nullable tenant means "belongs to
/// someone, or to everyone, depending on who asks", which is how cross-tenant
/// leaks happen. Data shared by all tenants belongs to
/// <see cref="MultiTenancy.TenantConstants.SystemTenantId"/> instead.
/// </para>
/// </summary>
public interface ITenantEntity
{
    Guid TenantId { get; set; }
}