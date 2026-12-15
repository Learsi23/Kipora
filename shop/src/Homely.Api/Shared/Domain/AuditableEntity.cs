namespace Tiendaza.Api.Shared.Domain;

/// <summary>
/// Convenience base for the common case: a tenant-scoped, audited, soft-deletable entity.
/// Implement the interfaces directly when an entity needs a different mix.
/// </summary>
public abstract class AuditableEntity : BaseEntity, IAuditableEntity, ISoftDeletable, ITenantEntity
{
    public Guid TenantId { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }

    public DateTimeOffset? DeletedAt { get; set; }
    public Guid? DeletedBy { get; set; }
}