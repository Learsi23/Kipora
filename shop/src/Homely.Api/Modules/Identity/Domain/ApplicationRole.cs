using System.ComponentModel.DataAnnotations;

using Tiendaza.Api.Shared.Domain;

using Microsoft.AspNetCore.Identity;

namespace Tiendaza.Api.Modules.Identity.Domain;

/// <summary>
/// Roles are tenant-scoped: every shop defines its own. Roles shared by all tenants
/// are seeded under <see cref="Shared.MultiTenancy.TenantConstants.SystemTenantId"/>.
/// </summary>
public sealed class ApplicationRole : IdentityRole<Guid>, ITenantEntity
{
    [MaxLength(300)]
    public string? Description { get; set; }

    public Guid TenantId { get; set; }
}