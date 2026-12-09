namespace Tiendaza.Api.Shared.Domain;

/// <summary>
/// Rows are filtered out of every query by a global query filter once
/// <see cref="DeletedAt"/> is set. Deletes are intercepted and turned into updates.
/// </summary>
public interface ISoftDeletable
{
    DateTimeOffset? DeletedAt { get; set; }
    Guid? DeletedBy { get; set; }
}