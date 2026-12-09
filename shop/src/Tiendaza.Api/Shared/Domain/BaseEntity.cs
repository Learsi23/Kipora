namespace Tiendaza.Api.Shared.Domain;

/// <summary>
/// Base for every persisted entity. Ids are UUID v7 (time-ordered) so that
/// clustered/B-tree indexes stay sequential instead of fragmenting like UUID v4.
/// </summary>
public abstract class BaseEntity
{
    public Guid Id { get; set; } = Guid.CreateVersion7();
}