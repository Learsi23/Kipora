namespace Tiendaza.Api.Shared.Domain;

/// <summary>
/// Stamped automatically by <see cref="Persistence.Interceptors.AuditingInterceptor"/>.
/// Never set these by hand.
/// </summary>
public interface IAuditableEntity
{
    DateTimeOffset CreatedAt { get; set; }
    Guid? CreatedBy { get; set; }
    DateTimeOffset? UpdatedAt { get; set; }
    Guid? UpdatedBy { get; set; }
}