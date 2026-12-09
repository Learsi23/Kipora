using System.ComponentModel.DataAnnotations;

using Microsoft.EntityFrameworkCore;

using Tiendaza.Api.Shared.Domain;

namespace Tiendaza.Api.Modules.Catalog.Domain;

public sealed class Category : AuditableEntity
{
    [MaxLength(100)]
    public required string Name { get; set; }

    [MaxLength(120)]
    public required string Slug { get; set; }
}

public sealed class Brand : AuditableEntity
{
    [MaxLength(100)]
    public required string Name { get; set; }

    [MaxLength(120)]
    public required string Slug { get; set; }
}

/// <summary>
/// A product for sale. <see cref="Price"/> is the price the customer pays, VAT included,
/// in Swedish kronor: a B2C shop shows and charges gross prices.
/// <para>
/// <see cref="Stock"/> is only ever lowered with a conditional UPDATE
/// (<c>stock = stock - n WHERE stock &gt;= n</c>), never by reading it, subtracting in C# and
/// saving: two customers buying the last unit at the same time must not both get it.
/// </para>
/// </summary>
public sealed class Product : AuditableEntity
{
    [MaxLength(32)]
    public required string Sku { get; set; }

    [MaxLength(200)]
    public required string Name { get; set; }

    [MaxLength(220)]
    public required string Slug { get; set; }

    [MaxLength(2000)]
    public string Description { get; set; } = string.Empty;

    [Precision(10, 2)]
    public decimal Price { get; set; }

    public int Stock { get; set; }

    public bool IsActive { get; set; } = true;

    public Guid CategoryId { get; set; }
    public Category? Category { get; set; }

    public Guid BrandId { get; set; }
    public Brand? Brand { get; set; }
}
