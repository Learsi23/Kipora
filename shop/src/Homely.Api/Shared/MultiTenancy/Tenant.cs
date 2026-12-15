using System.ComponentModel.DataAnnotations;

using Tiendaza.Api.Shared.Domain;

namespace Tiendaza.Api.Shared.MultiTenancy;

/// <summary>
/// A tenant is not itself tenant-scoped, so it deliberately does not implement
/// <see cref="ITenantEntity"/> and is never touched by the global query filter.
/// </summary>
public sealed class Tenant : BaseEntity, IAuditableEntity
{
    /// <summary>URL-safe identifier used for subdomain or header resolution.</summary>
    [MaxLength(64)]
    public required string Slug { get; set; }

    [MaxLength(200)]
    public required string Name { get; set; }

    public bool IsActive { get; set; } = true;

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}