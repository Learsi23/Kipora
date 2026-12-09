using System.ComponentModel.DataAnnotations;

using Tiendaza.Api.Shared.Domain;
using Tiendaza.Api.Shared.MultiTenancy;
using Tiendaza.Api.Shared.Persistence;
using Tiendaza.Api.Shared.Security;

using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Tiendaza.Api.Shared.Auditing;

/// <summary>
/// Append-only log of actions that matter in an audit: exports and anonymisation of
/// personal data, integrations connected or removed, users invited. The database role the
/// app runs as is not allowed to UPDATE or DELETE these rows.
/// </summary>
public sealed class AuditEvent : BaseEntity, ITenantEntity
{
    public Guid TenantId { get; set; }

    public DateTimeOffset OccurredAt { get; set; }

    public Guid? UserId { get; set; }

    [MaxLength(64)]
    public required string Action { get; set; }

    [MaxLength(64)]
    public required string EntityType { get; set; }

    public Guid? EntityId { get; set; }

    /// <summary>Short and free of personal data: "12 activities", never a name or an email.</summary>
    [MaxLength(500)]
    public string? Details { get; set; }
}

/// <summary>Audits are read per workspace, newest first.</summary>
public sealed class AuditEventConfiguration : IEntityTypeConfiguration<AuditEvent>
{
    public void Configure(EntityTypeBuilder<AuditEvent> builder) =>
        builder.HasIndex(e => new { e.TenantId, e.OccurredAt });
}

public static class AuditActions
{
    public const string PersonalDataExported = "personal-data.exported";
    public const string PersonalDataAnonymized = "personal-data.anonymized";
    public const string IntegrationConnected = "integration.connected";
    public const string IntegrationDisconnected = "integration.disconnected";
    public const string UserInvited = "user.invited";
    public const string UserDeactivated = "user.deactivated";
}

public interface IAuditLog
{
    /// <summary>Adds the event to the current unit of work, so it is saved together with the change it describes.</summary>
    void Record(string action, string entityType, Guid? entityId, string? details = null);
}

public sealed class AuditLog(AppDbContext dbContext, ICurrentUser currentUser, ITenantContext tenant, TimeProvider clock)
    : IAuditLog
{
    public void Record(string action, string entityType, Guid? entityId, string? details = null) =>
        dbContext.AuditEvents.Add(new AuditEvent
        {
            TenantId = tenant.TenantId,
            OccurredAt = clock.GetUtcNow(),
            UserId = currentUser.UserId,
            Action = action,
            EntityType = entityType,
            EntityId = entityId,
            Details = details
        });
}
